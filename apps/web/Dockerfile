# kiorly-radiology radiology-web production image (static staff web). Build from the repository root:
#   docker build -f apps/web/Dockerfile -t radiology-web .
# Non-root nginx (uid 101) on port 8080. Serves apps/web/public at /app/ with the CSP the API's own static handler sends, and proxies every other path
# to $API_UPSTREAM (default radiology-api:4600) so the UI and API share one origin. Probe: GET /web-healthz (the API's /healthz and /readyz pass through).
FROM nginxinc/nginx-unprivileged:1.27.5-alpine
COPY ops/web/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY apps/web/public /usr/share/nginx/html/app
# "My Website" menu entry (provider website workspace): the address is a deployment value written into the page; empty keeps the entry hidden.
ARG MY_WEBSITE_URL=""
USER 0
RUN sed -i "s#name=\"kiorly-my-website\" content=\"\"#name=\"kiorly-my-website\" content=\"${MY_WEBSITE_URL}\"#" /usr/share/nginx/html/app/index.html
USER 101
ENV API_UPSTREAM=radiology-api:4600
ENV WEB_CSP="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
# Only the two variables above are substituted; nginx's own $uri, $host and similar are left alone.
ENV NGINX_ENVSUBST_FILTER="^(API_UPSTREAM|WEB_CSP)$"
EXPOSE 8080
USER 101
HEALTHCHECK --interval=15s --timeout=3s --retries=3 CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/web-healthz"]
