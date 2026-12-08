/**
 * Is a domain ready: does DNS point at the endpoint, and has Traefik got a
 * certificate for it? Used by MCP add_domain, check_domain and get_app_readiness.
 *
 * Where the endpoint is reachable from the internet isn't always known:
 *   - SSH and TLS endpoints: the addresses their host name resolves to
 *   - the local endpoint: DEPLOYNOW_PUBLIC_IP (comma separated), or the
 *     addresses of DeployNow's own domain (Settings → Domain)
 * Domains proxied by Cloudflare resolve to Cloudflare, which is fine.
 */
import dns from "dns/promises";
import net from "net";
import tls from "tls";
import type { Endpoint } from "@prisma/client";
import { blockedReason } from "../netGuard";
import { publicBaseUrl } from "../publicOrigin";

export type CertificateState = "pending" | "issued" | "failed" | "none";

export interface DnsState {
  /** The record to create, e.g. "A 203.0.113.7", or "" when DeployNow doesn't know the server's address */
  expected: string;
  /** What the name resolves to now: "A 1.2.3.4", "CNAME x.example.com", … */
  current: string[];
  /** null when the expected address is unknown */
  ok: boolean | null;
  note?: string;
}

export interface DomainState {
  host: string;
  dns: DnsState;
  certificate: CertificateState;
}

export interface DomainDeps {
  resolve4(host: string): Promise<string[]>;
  resolve6(host: string): Promise<string[]>;
  resolveCname(host: string): Promise<string[]>;
  /** true when host:443 serves a certificate valid for host */
  certificateValid(host: string, ip: string): Promise<boolean>;
}

const quiet = <T>(p: Promise<T[]>) => p.catch(() => [] as T[]);

export const defaultDomainDeps: DomainDeps = {
  resolve4: (h) => quiet(dns.resolve4(h)),
  resolve6: (h) => quiet(dns.resolve6(h)),
  resolveCname: (h) => quiet(dns.resolveCname(h)),
  certificateValid: (host, ip) =>
    new Promise((resolve) => {
      const socket = tls.connect({ host: ip, port: 443, servername: host, rejectUnauthorized: true, timeout: 5000 }, () => {
        const ok = socket.authorized;
        socket.end();
        resolve(ok);
      });
      socket.on("error", () => resolve(false));
      socket.on("timeout", () => {
        socket.destroy();
        resolve(false);
      });
    }),
};

// Cloudflare's published ranges (https://www.cloudflare.com/ips-v4)
const CLOUDFLARE_V4 = ["173.245.48.0/20", "103.21.244.0/22", "103.22.200.0/22", "103.31.4.0/22", "141.101.64.0/18", "108.162.192.0/18", "190.93.240.0/20", "188.114.96.0/20", "197.234.240.0/22", "198.41.128.0/17", "162.158.0.0/15", "104.16.0.0/13", "104.24.0.0/14", "172.64.0.0/13", "131.0.72.0/22"];
const cloudflare = new net.BlockList();
for (const c of CLOUDFLARE_V4) {
  const [addr, bits] = c.split("/");
  cloudflare.addSubnet(addr, Number(bits), "ipv4");
}

export function isCloudflare(ip: string): boolean {
  return net.isIPv4(ip) && cloudflare.check(ip, "ipv4");
}

/** The public addresses apps on this endpoint answer on, as far as DeployNow knows. */
export async function endpointAddresses(endpoint: Pick<Endpoint, "type" | "host">, deps: DomainDeps = defaultDomainDeps): Promise<string[]> {
  const out = new Set<string>();
  const add = async (hostOrIp: string) => {
    if (net.isIP(hostOrIp)) out.add(hostOrIp);
    else if (hostOrIp) for (const ip of await deps.resolve4(hostOrIp)) out.add(ip);
  };
  if (endpoint.type === "ssh" || endpoint.type === "tls") {
    await add(endpoint.host.replace(/^\[|\]$/g, ""));
  } else if (endpoint.type === "socket") {
    for (const ip of (process.env.DEPLOYNOW_PUBLIC_IP ?? "").split(",").map((s) => s.trim()).filter(Boolean)) out.add(ip);
    if (!out.size) {
      const base = publicBaseUrl();
      if (base) await add(new URL(base).hostname);
    }
  }
  // An address on the server's own network isn't what DNS should point at
  return [...out].filter((ip) => !blockedReason(ip) || out.size === 1);
}

export async function checkDns(host: string, expectedIps: string[], deps: DomainDeps = defaultDomainDeps): Promise<DnsState & { addresses: string[] }> {
  const [a, aaaa, cname] = await Promise.all([deps.resolve4(host), deps.resolve6(host), deps.resolveCname(host)]);
  const current = [...cname.map((c) => `CNAME ${c}`), ...a.map((ip) => `A ${ip}`), ...aaaa.map((ip) => `AAAA ${ip}`)];
  const v4 = expectedIps.filter((ip) => net.isIPv4(ip));
  const expected = v4.length ? `A ${v4[0]}` : expectedIps.length ? `AAAA ${expectedIps[0]}` : "";
  const addresses = [...a, ...aaaa];
  if (!addresses.length) {
    return { expected, current, ok: expectedIps.length ? false : null, note: `${host} has no A or AAAA record yet`, addresses };
  }
  if (addresses.every(isCloudflare)) {
    return { expected, current, ok: true, note: "Proxied by Cloudflare: make sure the record in Cloudflare points at the server, with SSL mode Full", addresses };
  }
  if (!expectedIps.length) {
    return { expected, current, ok: null, note: "DeployNow doesn't know this server's public address; set DEPLOYNOW_PUBLIC_IP to check DNS", addresses };
  }
  const ok = addresses.some((ip) => expectedIps.includes(ip));
  return { expected, current, ok, ...(ok ? {} : { note: `${host} points elsewhere: change it to ${expected}` }), addresses };
}

/**
 * DNS and certificate of one domain now. `since` is when the domain was added
 * (or the app last deployed): a certificate still missing well after that has failed.
 */
export async function domainState(
  host: string,
  endpoint: Pick<Endpoint, "type" | "host" | "proxyMode">,
  opts: { https: boolean; since?: Date | null; deployed: boolean },
  deps: DomainDeps = defaultDomainDeps,
): Promise<DomainState> {
  const expected = await endpointAddresses(endpoint, deps);
  const d = await checkDns(host, expected, deps);
  const { addresses, ...dnsState } = d;
  let certificate: CertificateState = "none";
  if (opts.https && endpoint.proxyMode !== "none") {
    // Connect to a public address only: never one DeployNow's metadata guard refuses
    const ip = addresses.find((x) => !blockedReason(x, { allowPrivate: true }));
    const valid = ip && opts.deployed ? await deps.certificateValid(host, ip) : false;
    if (valid) certificate = "issued";
    else if (opts.deployed && d.ok === true && opts.since && Date.now() - opts.since.getTime() > 30 * 60_000) certificate = "failed";
    else certificate = "pending";
  }
  return { host, dns: dnsState, certificate };
}
