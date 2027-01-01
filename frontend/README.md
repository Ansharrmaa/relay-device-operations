# React dashboard

This is an independent Vite and TypeScript project. It does not need Maven, Java or any database password.

1. Use Node 22. Run npm ci, then npm run dev. Local address is http://127.0.0.1:5173.
2. The browser calls relative /api/v1 addresses. The dev and preview servers proxy /api to http://127.0.0.1:8096 by default. Set API_TARGET before starting Vite to change the upstream host. Use the origin only without /api.
3. Run npm run build to generate dist. Deploy only the contents of dist to a web host that routes /api/ to the Spring Boot origin and preserves the full path. Disable response buffering for SSE. Use npm run preview for local build review.
4. Alternatively docker build -t relay-ui . creates an nginx image. Provide API_TARGET at runtime. The Compose default resolves http://backend:8096 inside the deployment network. The sample nginx template expects an HTTP upstream inside a private network.

The included proxy keeps browser calls same-origin. A static host without an API proxy will load the page but cannot retrieve device data.
