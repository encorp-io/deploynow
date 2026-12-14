# DeployNow landing page as a container: the static files in this folder,
# served by unprivileged nginx on port 8080. No build step.
#
#   docker build -t deploynow-site site
#   docker run --rm -p 8080:8080 deploynow-site
#
# In DeployNow: "Dockerfile from Git", Dockerfile site/Dockerfile, context site,
# then add a domain with port 8080. The Cloudflare deployment (deploynow.io)
# does not use this file.
FROM nginxinc/nginx-unprivileged:1.29-alpine

COPY --chown=nginx:nginx nginx.conf /etc/nginx/conf.d/default.conf
COPY --chown=nginx:nginx . /usr/share/nginx/html/
# Files that only matter to the build or to Cloudflare
RUN rm -f /usr/share/nginx/html/Dockerfile /usr/share/nginx/html/nginx.conf \
          /usr/share/nginx/html/.dockerignore /usr/share/nginx/html/_headers \
          /usr/share/nginx/html/README.md

ENV PORT=8080
EXPOSE 8080
USER nginx

HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/health || exit 1
