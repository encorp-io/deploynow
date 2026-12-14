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

COPY nginx.conf /etc/nginx/conf.d/default.conf
# .dockerignore keeps the other build-only files out; nginx.conf has to be in
# the context, so remove its copy from the web root (as root: the base image
# switches to the unprivileged user).
COPY . /usr/share/nginx/html/
USER root
RUN rm -f /usr/share/nginx/html/nginx.conf

ENV PORT=8080
EXPOSE 8080
USER nginx

HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8080/health || exit 1
