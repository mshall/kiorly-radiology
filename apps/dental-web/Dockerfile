# kiorly-radiology dental-web production image (static staff web). Build from the repository root:
#   docker build -f apps/dental-web/Dockerfile -t dental-web .
# Non-root nginx (uid 101) on port 8080. Serves apps/dental-web/public at /app/ with the CSP the API's own static handler sends, and proxies every other path
# to $API_UPSTREAM (default dental-api:4700) so the UI and API share one origin. Probe: GET /web-healthz (the API's /healthz and /readyz pass through).
FROM nginxinc/nginx-unprivileged:1.27.5-alpine
COPY ops/web/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY apps/dental-web/public /usr/share/nginx/html/app
ENV API_UPSTREAM=dental-api:4700
ENV WEB_CSP="default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
# Only the two variables above are substituted; nginx's own $uri, $host and similar are left alone.
ENV NGINX_ENVSUBST_FILTER="^(API_UPSTREAM|WEB_CSP)$"
EXPOSE 8080
USER 101
HEALTHCHECK --interval=15s --timeout=3s --retries=3 CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/web-healthz"]
