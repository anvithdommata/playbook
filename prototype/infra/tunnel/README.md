# Future named tunnel only

No tunnel has been created or started. Publishing exposes the app to the internet. Leave this profile off during local testing.

1. In Cloudflare Zero Trust choose Networks → Connectors → Cloudflare Tunnels → Create a tunnel → Cloudflared. Name it playbook. Use a domain already under your control.
2. Copy just the connector token from the Docker setup instructions into the ignored prototype/.env.tunnel as `TUNNEL_TOKEN=REPLACE_ME`. Restrict access to this file. Do not paste the install command into a shell.
3. Add a published application route for the chosen hostname with HTTP service `proxy:8080`. Restrict access in Cloudflare Access and enable HTTPS redirection at the edge. The checked-in config.example.yml shows the equivalent locally managed named-tunnel configuration. Token mode uses the dashboard route and needs no credentials JSON.
4. Set `PUBLIC_ORIGIN=https://YOUR_HOSTNAME` and `NODE_ENV=production` in .env.scale. Confirm secure authentication, origin checks and production email settings before exposing the app. Start the app with the Compose script first.
5. Only when explicitly ready to publish, from prototype run `docker compose --env-file .env.scale -p playbook-scale --profile tunnel up -d --no-deps cloudflared`. Verify the configured hostname and confirm /metrics returns 404. The tunnel's fixed edge IP is the only trusted source for CF-Connecting-IP.
6. Disconnect with `docker compose --env-file .env.scale -p playbook-scale --profile tunnel rm -sf cloudflared`. Remove the route, delete the connector and revoke its token. Restore the local environment before restarting.

See [Cloudflare's connector guide](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/).
