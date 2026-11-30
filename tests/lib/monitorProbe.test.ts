import { describe, it, expect, vi, beforeEach } from "vitest";

const runHelper = vi.fn();
vi.mock("@/lib/backup/helper", () => ({ runHelper: (...a: unknown[]) => runHelper(...a) }));

const OUT = "cpus=2\nload=0.5\nmemtotal=2000000\nmemavail=1000000\ndisktotal=50000000\ndiskfree=25000000\n";
const docker = (root?: string) => ({ info: async () => (root ? { DockerRootDir: root } : {}) }) as never;

describe("host probe", () => {
  beforeEach(() => runHelper.mockReset());

  it("mounts the data folder Docker reports (the snap's own folder)", async () => {
    runHelper.mockResolvedValue({ code: 0, stdout: OUT, stderr: "" });
    const { probeHost } = await import("@/lib/monitor");
    const m = await probeHost(docker("/var/snap/docker/common/var-lib-docker"));
    expect(runHelper.mock.calls[0][1].binds).toEqual(["/var/snap/docker/common/var-lib-docker:/host:ro"]);
    expect(m).toMatchObject({ cpus: 2, diskPath: "/var/snap/docker/common/var-lib-docker", diskTotal: 51_200_000_000 });
  });

  it("falls back to /var/lib/docker when Docker doesn't say", async () => {
    runHelper.mockResolvedValue({ code: 0, stdout: OUT, stderr: "" });
    const { probeHost } = await import("@/lib/monitor");
    await probeHost(docker());
    expect(runHelper.mock.calls[0][1].binds).toEqual(["/var/lib/docker:/host:ro"]);
  });

  it("still reports CPU, memory and disk when the mount is refused", async () => {
    runHelper
      .mockRejectedValueOnce(new Error("error while creating mount source path '/var/lib/docker': mkdir /var/lib/docker: read-only file system"))
      .mockResolvedValueOnce({ code: 0, stdout: OUT, stderr: "" });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { probeHost } = await import("@/lib/monitor");
    const m = await probeHost(docker("/var/lib/docker"));
    expect(runHelper).toHaveBeenCalledTimes(2);
    expect(runHelper.mock.calls[1][1].binds).toEqual([]);
    expect(m.memTotal).toBe(2_048_000_000);
    expect(m.diskTotal).toBe(51_200_000_000);
  });
});
