# Managed connections (validation only)

This overlay omits the local database, Redis and volumes. The application reads the same `connections` Secret in both environments. Before any future deployment a secret manager integration must materialize this Secret in playbook with these two keys. Never store actual values in the overlay.

- `DATABASE_URL` follows `postgres://APP_USER:ESCAPED_PASSWORD@RDS_ENDPOINT:5432/playbook?sslmode=verify-full&sslrootcert=/certs/rds.pem`. Mount the regional trust bundle in each app and migration container.
- `REDIS_URL` follows `rediss://:ESCAPED_TOKEN@PRIMARY_ENDPOINT:6379`.

The example account, image tag and public origin must be replaced. See ../../terraform/README.md for the remaining integration steps.
