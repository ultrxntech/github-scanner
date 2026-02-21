interface Env {
  GITHUB_TOKEN: string;
  SCANNER_BOT_TOKEN: string;
}

// ─── Types ───

interface GHRepo {
  name: string;
  full_name: string;
  fork: boolean;
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  size: number;
  created_at: string;
  updated_at: string;
  pushed_at: string;
  language: string | null;
  has_wiki: boolean;
  archived: boolean;
  description: string | null;
  license: { spdx_id: string } | null;
  topics: string[];
  default_branch: string;
  owner: { login: string; type: string };
}

interface GHUser {
  login: string;
  name: string | null;
  bio: string | null;
  blog: string | null;
  twitter_username: string | null;
  company: string | null;
  location: string | null;
  public_repos: number;
  public_gists: number;
  followers: number;
  following: number;
  created_at: string;
  updated_at: string;
  type: string;
  avatar_url: string;
}

interface GHCommit {
  sha: string;
  commit: {
    message: string;
    author: { date: string; name: string; email: string };
    committer: { date: string };
  };
  author: { login: string } | null;
}

interface GHContributor {
  login: string;
  contributions: number;
  type: string;
}

interface GHPull {
  state: string;
  user: { login: string } | null;
  merged_at: string | null;
  created_at: string;
}

interface GHIssue {
  state: string;
  pull_request?: unknown;
  created_at: string;
  user: { login: string } | null;
  comments: number;
}

interface ScoreBreakdown {
  activity: number;
  codeQuality: number;
  community: number;
  creator: number;
  documentation: number;
}

// ─── GitHub API helpers ───

async function gh(path: string, token: string): Promise<Response> {
  return fetch(`https://api.github.com${path}`, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "github-scanner-bot",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
}

async function ghJson<T>(path: string, token: string): Promise<T | null> {
  const r = await gh(path, token);
  if (!r.ok) return null;
  return (await r.json()) as T;
}

async function ghJsonArr<T>(path: string, token: string): Promise<T[]> {
  const r = await gh(path, token);
  if (!r.ok) return [];
  return (await r.json()) as T[];
}

// ─── Utility ───

function daysBetween(a: string | Date, b: string | Date): number {
  return Math.abs(
    (new Date(a).getTime() - new Date(b).getTime()) / 86400000
  );
}

function daysAgo(d: string): number {
  return daysBetween(d, new Date().toISOString());
}

function clamp(v: number, min = 0, max = 10): number {
  return Math.min(max, Math.max(min, v));
}

function scoreEmoji(s: number): string {
  if (s >= 8) return "🟢";
  if (s >= 5) return "🟡";
  return "🔴";
}

function plural(n: number, s: string): string {
  return `${n} ${s}${n === 1 ? "" : "s"}`;
}

function timeAgo(dateStr: string): string {
  const d = daysAgo(dateStr);
  if (d < 1) return "today";
  if (d < 30) return `${Math.round(d)} days ago`;
  if (d < 365) return `${Math.round(d / 30)} months ago`;
  return `${(d / 365).toFixed(1)} years ago`;
}

function accountAge(dateStr: string): string {
  const d = daysAgo(dateStr);
  if (d < 30) return `${Math.round(d)} days`;
  if (d < 365) return `${Math.round(d / 30)} months`;
  return `${(d / 365).toFixed(1)} years`;
}

// ─── Repo scan ───

async function scanRepo(
  owner: string,
  repo: string,
  token: string
): Promise<string> {
  // Parallel fetch everything
  const [repoData, commits100, contributors, pulls100, issues100, ownerData, readmeRes, contributingRes] =
    await Promise.all([
      ghJson<GHRepo>(`/repos/${owner}/${repo}`, token),
      ghJsonArr<GHCommit>(`/repos/${owner}/${repo}/commits?per_page=100`, token),
      ghJsonArr<GHContributor>(`/repos/${owner}/${repo}/contributors?per_page=100`, token),
      ghJsonArr<GHPull>(`/repos/${owner}/${repo}/pulls?state=all&per_page=100`, token),
      ghJsonArr<GHIssue>(`/repos/${owner}/${repo}/issues?state=all&per_page=100`, token),
      ghJson<GHUser>(`/users/${owner}`, token),
      gh(`/repos/${owner}/${repo}/readme`, token),
      gh(`/repos/${owner}/${repo}/contents/CONTRIBUTING.md`, token),
    ]);

  if (!repoData) return "❌ Repository not found or inaccessible.";

  // Parse data
  const issues = issues100.filter((i) => !i.pull_request);
  const openIssues = issues.filter((i) => i.state === "open").length;
  const closedIssues = issues.filter((i) => i.state === "closed").length;
  const openPRs = pulls100.filter((p) => p.state === "open").length;
  const closedPRs = pulls100.filter((p) => p.state === "closed").length;
  const mergedPRs = pulls100.filter((p) => p.merged_at).length;

  const communityPRs = pulls100.filter(
    (p) => p.user && p.user.login.toLowerCase() !== owner.toLowerCase()
  ).length;

  const hasReadme = readmeRes.ok;
  const hasLicense = !!repoData.license;
  const hasContributing = contributingRes.ok;

  const repoAgeDays = daysAgo(repoData.created_at);
  const lastPushDays = daysAgo(repoData.pushed_at);

  // Commit analysis
  const commitDates = commits100.map((c) => new Date(c.commit.author.date).getTime());
  const uniqueAuthors = new Set(commits100.map((c) => c.author?.login ?? c.commit.author.email));

  // Check for bulk dump: many commits in short window
  let bulkDumpRatio = 0;
  if (commitDates.length > 5) {
    const sorted = [...commitDates].sort((a, b) => a - b);
    const totalSpan = sorted[sorted.length - 1] - sorted[0];
    if (totalSpan > 0) {
      // Check if >50% of commits happened in <5% of the time span
      const windowSize = totalSpan * 0.05;
      let maxInWindow = 0;
      for (let i = 0; i < sorted.length; i++) {
        let count = 0;
        for (let j = i; j < sorted.length && sorted[j] - sorted[i] <= windowSize; j++) {
          count++;
        }
        maxInWindow = Math.max(maxInWindow, count);
      }
      bulkDumpRatio = maxInWindow / sorted.length;
    }
  }

  const ownerAgeDays = ownerData ? daysAgo(ownerData.created_at) : 0;
  const contribCount = contributors.length;
  const realContribs = contributors.filter(
    (c) => c.type === "User" && c.contributions >= 2
  ).length;

  // ─── Scoring ───

  // Activity (weight: 25%)
  let activityScore = 5;
  if (lastPushDays < 7) activityScore += 3;
  else if (lastPushDays < 30) activityScore += 2;
  else if (lastPushDays < 90) activityScore += 1;
  else if (lastPushDays > 365) activityScore -= 3;
  else if (lastPushDays > 180) activityScore -= 1;

  if (commits100.length >= 80) activityScore += 1; // likely many more
  else if (commits100.length < 10) activityScore -= 2;

  if (bulkDumpRatio > 0.6) activityScore -= 2; // bulk dump pattern
  if (repoAgeDays > 365 && commits100.length >= 50) activityScore += 1;

  activityScore = clamp(activityScore);

  // Code Quality (weight: 20%)
  let codeScore = 5;
  if (repoData.fork) codeScore -= 2;
  if (repoData.size > 100) codeScore += 1;
  if (repoData.language) codeScore += 1;
  if (repoData.topics && repoData.topics.length >= 2) codeScore += 1;
  if (uniqueAuthors.size > 1) codeScore += 1;
  if (uniqueAuthors.size >= 5) codeScore += 1;
  if (repoData.size < 10 && commits100.length < 5) codeScore -= 2;

  codeScore = clamp(codeScore);

  // Community (weight: 25%)
  let communityScore = 3;
  if (repoData.stargazers_count >= 10) communityScore += 1;
  if (repoData.stargazers_count >= 100) communityScore += 1;
  if (repoData.stargazers_count >= 1000) communityScore += 1;
  if (repoData.forks_count >= 5) communityScore += 1;
  if (communityPRs > 0) communityScore += 2;
  if (communityPRs >= 10) communityScore += 1;
  if (closedIssues > 0) communityScore += 1;
  if (issues.length > 0 && closedIssues / issues.length > 0.5) communityScore += 1;

  // Penalize: stars but no community engagement
  if (repoData.stargazers_count > 100 && communityPRs === 0 && closedIssues === 0) {
    communityScore -= 2;
  }

  communityScore = clamp(communityScore);

  // Creator (weight: 15%)
  let creatorScore = 5;
  if (ownerAgeDays > 365 * 2) creatorScore += 2;
  else if (ownerAgeDays > 365) creatorScore += 1;
  else if (ownerAgeDays < 90) creatorScore -= 3;
  else if (ownerAgeDays < 180) creatorScore -= 1;

  if (ownerData) {
    if (ownerData.followers >= 10) creatorScore += 1;
    if (ownerData.followers >= 100) creatorScore += 1;
    if (ownerData.bio) creatorScore += 1;
  }

  // Very new account with big project = sus
  if (ownerAgeDays < 180 && repoData.stargazers_count > 50) creatorScore -= 2;

  creatorScore = clamp(creatorScore);

  // Documentation (weight: 15%)
  let docScore = 2;
  if (hasReadme) docScore += 3;
  if (hasLicense) docScore += 2;
  if (hasContributing) docScore += 2;
  if (repoData.description) docScore += 1;

  docScore = clamp(docScore);

  const scores: ScoreBreakdown = {
    activity: activityScore,
    codeQuality: codeScore,
    community: communityScore,
    creator: creatorScore,
    documentation: docScore,
  };

  const totalScore =
    scores.activity * 0.25 +
    scores.codeQuality * 0.2 +
    scores.community * 0.25 +
    scores.creator * 0.15 +
    scores.documentation * 0.15;

  const roundedScore = Math.round(totalScore * 10) / 10;

  // ─── Build flags ───
  const greenFlags: string[] = [];
  const redFlags: string[] = [];

  // Account age
  if (ownerAgeDays > 365) greenFlags.push(`Account is ${accountAge(ownerData?.created_at ?? repoData.created_at)} old`);
  else if (ownerAgeDays < 90) redFlags.push(`Account only ${accountAge(ownerData?.created_at ?? repoData.created_at)} old`);

  // Commits
  if (commits100.length >= 50 && repoAgeDays > 90) {
    greenFlags.push(`${commits100.length}+ commits over ${accountAge(repoData.created_at)} (organic pattern)`);
  } else if (commits100.length < 10) {
    redFlags.push(`Only ${commits100.length} commits`);
  }

  if (bulkDumpRatio > 0.6) redFlags.push("Commit history looks like a bulk dump");

  // Contributors
  if (realContribs >= 3) greenFlags.push(`${realContribs} contributors with real profiles`);
  else if (contribCount <= 1) redFlags.push("All commits from a single author");

  // Activity
  if (lastPushDays < 30) greenFlags.push(`Active — last push ${timeAgo(repoData.pushed_at)}`);
  else if (lastPushDays > 180) redFlags.push(`Inactive — last push ${timeAgo(repoData.pushed_at)}`);

  // Docs
  const docs: string[] = [];
  if (hasReadme) docs.push("README");
  if (hasLicense) docs.push("LICENSE");
  if (hasContributing) docs.push("CONTRIBUTING");
  if (docs.length >= 2) greenFlags.push(`Has ${docs.join(", ")}`);
  if (!hasReadme) redFlags.push("No README");
  if (!hasLicense) redFlags.push("No LICENSE");

  // Stars
  if (repoData.stargazers_count >= 100) greenFlags.push(`${repoData.stargazers_count.toLocaleString()} stars`);

  // Community
  if (communityPRs === 0 && pulls100.length > 0) redFlags.push("No community PRs — all from owner");
  if (communityPRs === 0 && closedIssues === 0 && repoData.stargazers_count > 50) {
    redFlags.push("Stars but zero community engagement");
  }

  // Fork
  if (repoData.fork) redFlags.push("This is a fork");

  // Build message
  let msg = `🔍 GitHub Scan — ${repoData.full_name}\n\nTrust Score: ${roundedScore.toFixed(1)}/10 ${scoreEmoji(roundedScore)}\n`;

  if (greenFlags.length > 0) {
    msg += `\n✅ Green Flags:\n${greenFlags.map((f) => `• ${f}`).join("\n")}\n`;
  }
  if (redFlags.length > 0) {
    msg += `\n🚩 Red Flags:\n${redFlags.map((f) => `• ${f}`).join("\n")}\n`;
  }

  msg += `\n📊 Breakdown:\nActivity: ${scores.activity}/10\nCode Quality: ${scores.codeQuality}/10\nCommunity: ${scores.community}/10\nCreator: ${scores.creator}/10\nDocumentation: ${scores.documentation}/10`;

  return msg;
}

// ─── Profile scan ───

async function scanProfile(username: string, token: string): Promise<string> {
  const [user, repos] = await Promise.all([
    ghJson<GHUser>(`/users/${username}`, token),
    ghJsonArr<GHRepo>(`/users/${username}/repos?per_page=100&sort=updated`, token),
  ]);

  if (!user) return "❌ User not found.";

  const ageDays = daysAgo(user.created_at);
  const totalStars = repos.reduce((s, r) => s + r.stargazers_count, 0);
  const languages = new Set(repos.filter((r) => r.language).map((r) => r.language));
  const originalRepos = repos.filter((r) => !r.fork);
  const recentlyActive = repos.filter((r) => daysAgo(r.pushed_at) < 90).length;

  // ─── Scoring ───

  // Activity (25%)
  let activityScore = 4;
  if (recentlyActive >= 3) activityScore += 3;
  else if (recentlyActive >= 1) activityScore += 1;
  if (originalRepos.length >= 10) activityScore += 2;
  else if (originalRepos.length >= 5) activityScore += 1;
  if (repos.length > 0 && repos[0].pushed_at && daysAgo(repos[0].pushed_at) > 180) activityScore -= 2;
  activityScore = clamp(activityScore);

  // Code Quality (20%)
  let codeScore = 5;
  if (languages.size >= 3) codeScore += 2;
  else if (languages.size >= 2) codeScore += 1;
  if (originalRepos.length > repos.length * 0.5) codeScore += 1;
  else if (repos.length > 0 && originalRepos.length < repos.length * 0.2) codeScore -= 2;
  const avgStars = repos.length > 0 ? totalStars / repos.length : 0;
  if (avgStars >= 10) codeScore += 1;
  codeScore = clamp(codeScore);

  // Community (25%)
  let communityScore = 3;
  if (user.followers >= 10) communityScore += 1;
  if (user.followers >= 50) communityScore += 1;
  if (user.followers >= 200) communityScore += 2;
  if (totalStars >= 50) communityScore += 1;
  if (totalStars >= 500) communityScore += 1;
  // Botted follower check
  if (user.followers > 100 && user.following > user.followers * 2) communityScore -= 2;
  communityScore = clamp(communityScore);

  // Creator identity (15%)
  let creatorScore = 3;
  if (ageDays > 365 * 3) creatorScore += 3;
  else if (ageDays > 365) creatorScore += 2;
  else if (ageDays > 180) creatorScore += 1;
  else if (ageDays < 60) creatorScore -= 2;
  if (user.bio) creatorScore += 1;
  if (user.blog || user.twitter_username) creatorScore += 1;
  if (user.company) creatorScore += 1;
  if (user.name) creatorScore += 1;
  // New account with lots of stars = sus
  if (ageDays < 180 && totalStars > 100) creatorScore -= 3;
  creatorScore = clamp(creatorScore);

  // Documentation (15%)
  let docScore = 5;
  const reposWithDesc = repos.filter((r) => r.description).length;
  if (repos.length > 0 && reposWithDesc / repos.length > 0.7) docScore += 2;
  if (repos.length > 0 && reposWithDesc / repos.length < 0.3) docScore -= 2;
  const reposWithLicense = repos.filter((r) => r.license).length;
  if (repos.length > 0 && reposWithLicense / repos.length > 0.5) docScore += 2;
  docScore = clamp(docScore);

  const scores: ScoreBreakdown = {
    activity: activityScore,
    codeQuality: codeScore,
    community: communityScore,
    creator: creatorScore,
    documentation: docScore,
  };

  const totalScore =
    scores.activity * 0.25 +
    scores.codeQuality * 0.2 +
    scores.community * 0.25 +
    scores.creator * 0.15 +
    scores.documentation * 0.15;

  const roundedScore = Math.round(totalScore * 10) / 10;

  // ─── Flags ───
  const greenFlags: string[] = [];
  const redFlags: string[] = [];

  if (ageDays > 365) greenFlags.push(`Account is ${accountAge(user.created_at)} old`);
  else if (ageDays < 90) redFlags.push(`Account only ${accountAge(user.created_at)} old`);

  if (user.name) greenFlags.push(`Real name: ${user.name}`);
  if (user.bio) greenFlags.push("Has bio");
  if (user.blog || user.twitter_username || user.company) greenFlags.push("Has social links/company");
  if (!user.bio && !user.blog && !user.name) redFlags.push("Empty profile — no bio, name, or links");

  if (originalRepos.length >= 10) greenFlags.push(`${originalRepos.length} original repos`);
  else if (originalRepos.length < 3) redFlags.push(`Only ${originalRepos.length} original repos`);

  if (languages.size >= 3) greenFlags.push(`${languages.size} languages used`);

  if (user.followers >= 50) greenFlags.push(`${user.followers} followers`);
  if (user.followers < 5 && totalStars > 100) redFlags.push("Very few followers despite high star count");

  if (totalStars >= 100) greenFlags.push(`${totalStars.toLocaleString()} total stars across repos`);

  if (recentlyActive >= 3) greenFlags.push(`${recentlyActive} repos active in last 90 days`);
  else if (recentlyActive === 0) redFlags.push("No recent activity (90+ days)");

  if (user.followers > 100 && user.following > user.followers * 2) {
    redFlags.push("Following/follower ratio suggests follow-for-follow");
  }

  if (ageDays < 180 && totalStars > 100) redFlags.push("New account with high star count");

  let msg = `🔍 GitHub Scan — ${user.login}\n\nTrust Score: ${roundedScore.toFixed(1)}/10 ${scoreEmoji(roundedScore)}\n`;

  if (greenFlags.length > 0) {
    msg += `\n✅ Green Flags:\n${greenFlags.map((f) => `• ${f}`).join("\n")}\n`;
  }
  if (redFlags.length > 0) {
    msg += `\n🚩 Red Flags:\n${redFlags.map((f) => `• ${f}`).join("\n")}\n`;
  }

  msg += `\n📊 Breakdown:\nActivity: ${scores.activity}/10\nCode Quality: ${scores.codeQuality}/10\nCommunity: ${scores.community}/10\nCreator: ${scores.creator}/10\nDocumentation: ${scores.documentation}/10`;

  return msg;
}

// ─── Telegram helpers ───

async function sendMessage(
  chatId: number,
  text: string,
  token: string,
  replyToMessageId?: number
): Promise<void> {
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      reply_to_message_id: replyToMessageId,
    }),
  });
}

async function sendChatAction(chatId: number, action: string, token: string): Promise<void> {
  await fetch(`https://api.telegram.org/bot${token}/sendChatAction`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, action }),
  });
}

// ─── URL parsing ───

function parseGitHubUrl(text: string): { type: "repo"; owner: string; repo: string } | { type: "profile"; username: string } | null {
  const match = text.match(/github\.com\/([a-zA-Z0-9_.-]+)(?:\/([a-zA-Z0-9_.-]+))?/);
  if (!match) return null;
  const owner = match[1];
  const repo = match[2];
  // Ignore GitHub pages like /settings, /sponsors, etc.
  const reservedPaths = new Set(["settings", "sponsors", "orgs", "features", "marketplace", "explore", "topics", "trending", "collections", "events", "about", "pricing", "security", "login", "signup", "join"]);
  if (repo && reservedPaths.has(repo.toLowerCase())) {
    return { type: "profile", username: owner };
  }
  if (repo) return { type: "repo", owner, repo: repo.replace(/\.git$/, "") };
  return { type: "profile", username: owner };
}

// ─── Worker entry ───

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/webhook" && request.method === "POST") {
      const body = await request.json() as Record<string, unknown>;
      const message = body.message as
        | { chat: { id: number }; text?: string; message_id: number; from?: { first_name?: string } }
        | undefined;

      if (!message?.text) return new Response("ok");

      const chatId = message.chat.id;
      const text = message.text.trim();

      // /start command
      if (text === "/start") {
        await sendMessage(
          chatId,
          "👋 Send me a GitHub link and I'll scan it for trust signals.\n\nSupported:\n• Profile: github.com/username\n• Repo: github.com/username/repo\n\nI'll analyze activity, community, code quality, and more — then give you a trust score out of 10.",
          env.SCANNER_BOT_TOKEN,
          message.message_id
        );
        return new Response("ok");
      }

      const parsed = parseGitHubUrl(text);
      if (!parsed) {
        // Only respond if it looks like they're trying to use the bot
        if (text.includes("github") || text.startsWith("/")) {
          await sendMessage(
            chatId,
            "🤔 I couldn't parse that. Send me a valid GitHub link:\n• github.com/username\n• github.com/username/repo",
            env.SCANNER_BOT_TOKEN,
            message.message_id
          );
        }
        return new Response("ok");
      }

      // Show typing indicator
      await sendChatAction(chatId, "typing", env.SCANNER_BOT_TOKEN);

      let result: string;
      try {
        if (parsed.type === "repo") {
          result = await scanRepo(parsed.owner, parsed.repo, env.GITHUB_TOKEN);
        } else {
          result = await scanProfile(parsed.username, env.GITHUB_TOKEN);
        }
      } catch (e) {
        result = `❌ Error scanning: ${e instanceof Error ? e.message : "Unknown error"}`;
      }

      await sendMessage(chatId, result, env.SCANNER_BOT_TOKEN, message.message_id);
      return new Response("ok");
    }

    // Health check
    if (url.pathname === "/" || url.pathname === "/health") {
      return new Response("GitHub Scanner Bot is running 🟢");
    }

    return new Response("Not found", { status: 404 });
  },
};
