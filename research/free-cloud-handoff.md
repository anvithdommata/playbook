# Free-only cloud hosting

The user requests both Fantasy App and NFL Predictions be privately accessible
in the cloud, without the laptop acting as server. Free hosting only; do not
provision paid resources or upgrade an account. Do not delete local folders.

Candidate: Oracle Cloud Always Free ARM VM. Official documentation checked
October 28, 2026 lists 2 OCPUs / 12 GB RAM equivalent, 200 GB combined boot/block
storage and 20 GB object storage. Availability depends on home-region capacity;
Oracle can reclaim idle instances. This is not guaranteed permanent uptime.

Source: https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm

Render/Koyeb free web instances sleep and do not support the persistent local
disk this SQLite app needs. They do not directly meet the combined app/browser
collector requirement. Do not disguise paid trials as permanent free hosting.

Next required input is an available free cloud account/instance. No account,
cloud machine or access credential was provided and nothing was uploaded.

Before migration: inventory actual project/data sizes against the free disk
quota; read current NFL Predictions checkpoints and verify running writers.
Copy projects into separate private directories and preserve model ownership,
frozen forecasts and artifacts. Keep credentials outside source, database and
model data outside the public web root, and take consistent database snapshots.
No model job or collector should start merely because files were transferred.

The existing Node/SQLite runtime needs a persistent disk and one API instance.
Use a compatible ARM build if choosing an ARM machine. Browser collector needs
its own persistent authenticated session; the T3 Yahoo session does not transfer
automatically. Schedule-aware one-minute collection is still pending and must
not overlap another collector. Expanded assistant tools are also pending.

User authorized moving both projects, but model code must remain private. Never
publish a model repository or upload keys as part of a generic source archive.
