# Backend deploy (EC2 + GitHub Actions)

## What happens on push to `main`

1. GitHub Actions SSHs into the EC2 box  
2. `git fetch` + `git reset --hard origin/main` (`.env` is gitignored — kept)  
3. `npm ci` → `npm run build`  
4. `pm2 restart ecommerce-backend --update-env`

Manual deploy on the server:

```bash
cd ~/apps/backend && bash scripts/deploy.sh
```

## One-time GitHub secrets

Repo: https://github.com/nitinjha04/template_ecommerce_BE  
**Settings → Secrets and variables → Actions → New repository secret**

| Secret name   | Value                                      |
|---------------|--------------------------------------------|
| `EC2_HOST`    | `13.202.92.174`                            |
| `EC2_USER`    | `ec2-user`                                 |
| `EC2_SSH_KEY` | Full private key from `.github-deploy-key.pem` (local only; never commit) |

Open `.github-deploy-key.pem` on your machine, copy **everything** including:

```text
-----BEGIN OPENSSH PRIVATE KEY-----
...
-----END OPENSSH PRIVATE KEY-----
```

Paste that as `EC2_SSH_KEY`.

## After secrets are set

1. Push these CI files to `main` (or run **Actions → Deploy Backend to EC2 → Run workflow**)  
2. Confirm the run is green  
3. Optional: delete local `.github-deploy-key.pem` after the secret is saved (key stays on the server + in GitHub)

## Notes

- Do **not** commit `.env`, `.env.production`, or `*.pem`  
- Env changes on the server still need a restart: `pm2 restart ecommerce-backend --update-env` (or any push that triggers deploy)  
- First successful CI run needs `scripts/deploy.sh` on `main` (included in this change)
