# GitHub Scanner Bot 🔍

A Telegram bot that scans GitHub profiles and repositories, returning a trust report with a score out of 10.

Send a GitHub link → get an instant trust assessment.

## What It Scans

### Repositories
- Commit history (age, frequency, organic vs bulk dumps)
- Contributors (count, real vs empty profiles)
- Stars & forks
- Issues & PRs (community engagement, open/closed ratio)
- Code signals (fork status, size, languages)
- Documentation (README, LICENSE, CONTRIBUTING)
- Activity (last push, maintenance status)

### Profiles
- Account age
- Repos (count, variety, original vs forks)
- Followers/following ratio
- Bio & social links
- Stars received across repos
- Recent activity

## Scoring

Weighted average of 5 categories (0-10 each):

| Category | Weight | What it measures |
|---|---|---|
| Activity | 25% | Recent commits, maintenance, organic history |
| Code Quality | 20% | Languages, original work, size, topics |
| Community | 25% | Stars, forks, community PRs, issue engagement |
| Creator | 15% | Account age, profile completeness, followers |
| Documentation | 15% | README, LICENSE, descriptions |

**Color coding:**
- 🟢 8-10 = Legit
- 🟡 5-7.9 = Proceed with caution
- 🔴 0-4.9 = Suspicious

## Setup & Deploy

### Prerequisites
- [Node.js](https://nodejs.org/) 18+
- [Wrangler CLI](https://developers.cloudflare.com/workers/wrangler/) (`npm i -g wrangler`)
- Cloudflare account
- GitHub personal access token (fine-grained, public repo read-only)
- Telegram bot token (from [@BotFather](https://t.me/BotFather))

### 1. Clone & Install
```bash
git clone https://github.com/ultrxntech/github-scanner.git
cd github-scanner
npm install
```

### 2. Set Cloudflare Secrets
```bash
wrangler secret put GITHUB_TOKEN
# paste your GitHub PAT

wrangler secret put SCANNER_BOT_TOKEN
# paste your Telegram bot token
```

### 3. Deploy
```bash
npm run deploy
```

Note the deployed URL (e.g. `https://github-scanner.your-subdomain.workers.dev`).

### 4. Set Telegram Webhook
```bash
curl "https://api.telegram.org/bot<YOUR_BOT_TOKEN>/setWebhook?url=https://github-scanner.your-subdomain.workers.dev/webhook"
```

### 5. Test
Send a GitHub link to your bot on Telegram!

## Local Development
```bash
# Create .dev.vars file with your secrets:
echo "GITHUB_TOKEN=your_token" >> .dev.vars
echo "SCANNER_BOT_TOKEN=your_bot_token" >> .dev.vars

npm run dev
```

## Tech Stack
- **Runtime:** Cloudflare Workers (TypeScript)
- **Telegram:** Webhook-based
- **GitHub API:** REST v3 (5000 req/hr with token)

## License
MIT
