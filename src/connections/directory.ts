import type { CatalogApp, ConnectionAccount } from "@/server/connections";

export const categories = ["Productivity", "Communication", "Development", "Files & design", "Music & video", "Social"] as const;
type Category = typeof categories[number];
type Pick = [slug: string, category: Category, hint: string, question?: string];

// Editorial copy only. Availability always comes from this user's live catalog.
const picks: Pick[] = [
  ["googlecalendar", "Productivity", "Find a free hour between meetings.", "When do I have an hour free on Google Calendar today?"],
  ["notion", "Productivity", "Find a page or revisit project notes.", "Which Notion pages have changed recently?"],
  ["gmail", "Communication", "Look up a receipt or a booking.", "Find my most recent travel confirmation in Gmail."],
  ["spotify", "Music & video", "See the music you’ve been playing."],
  ["slack", "Communication", "Catch up on channel conversations.", "What are my latest mentions in Slack?"],
  ["github", "Development", "Find pull requests waiting for you.", "Which GitHub pull requests need my review?"],
  ["googledrive", "Files & design", "Find files across shared folders.", "Which Google Drive files changed this week?"],
  ["linear", "Development", "See your issues and their status.", "Which Linear issues are assigned to me?"],
  ["youtube", "Music & video", "Revisit your channel’s playlists.", "Show me the playlists on my YouTube channel."],
  ["todoist", "Productivity", "Check upcoming tasks and due dates.", "What’s due in Todoist today?"],
  ["figma", "Files & design", "Explore design files and comments."],
  ["googlesheets", "Productivity", "Read and compare spreadsheet data."],
  ["googledocs", "Files & design", "Look up a brief or read a document."],
  ["discord", "Communication", "Find your servers and channels."],
  ["dropbox", "Files & design", "Find documents and shared folders."],
  ["asana", "Productivity", "Catch up on your projects and tasks."],
  ["trello", "Productivity", "Check the cards on your boards."],
  ["airtable", "Productivity", "Find records across your bases."],
  ["canva", "Files & design", "Revisit designs and brand assets."],
  ["linkedin", "Social", "Look up your professional profile."],
  ["reddit", "Social", "Explore posts and discussions."],
  ["pinterest", "Social", "Find inspiration on your boards."],
  ["outlook", "Communication", "Find mail and review your schedule."],
  ["microsoft_teams", "Communication", "Catch up on your team channels."],
  ["zoom", "Communication", "Look up your upcoming meetings."],
  ["calendly", "Productivity", "See who booked time with you."],
  ["jira", "Development", "Check issues and sprint progress."],
  ["clickup", "Productivity", "Check tasks across your spaces."],
  ["miro", "Files & design", "Find shared boards and workshops."],
  ["googlephotos", "Files & design", "Review the photos you’ve shared."],
  ["googletasks", "Productivity", "See what’s next on your lists."],
  ["instagram", "Social", "Review posts from your account."],
];

const guide = new Map(picks.map(([slug, category, hint, question], rank) =>
  [slug, { category, hint, question, rank }] as const));

export type GalleryApp = CatalogApp & Partial<ConnectionAccount> & {
  category?: Category;
  hint: string;
  question?: string;
  rank: number;
};

function normalize(value: string) {
  return value.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "");
}

export function appDirectory(accounts: ConnectionAccount[], featured: CatalogApp[] = [], results: CatalogApp[] = []) {
  const index = new Map<string, GalleryApp>();
  for (const source of [...results, ...featured, ...accounts]) {
    const info = guide.get(source.toolkit);
    const prior = index.get(source.toolkit);
    const hint = info?.hint ?? ("description" in source ? source.description : undefined) ?? prior?.hint ?? "Explore this app’s available tools.";
    index.set(source.toolkit, { ...prior, ...source, ...info, hint, rank: info?.rank ?? picks.length });
  }
  return [...index.values()].sort((a, b) => a.rank - b.rank);
}

export function matches(app: GalleryApp, query: string) {
  const name = normalize(app.name);
  const term = normalize(query);
  if (!term || name.includes(term) || normalize(app.toolkit).includes(term)) return true;
  const text = normalize([app.name, app.hint, app.category, app.question].join(" "));
  return query.split(/\s+/).every(word => text.includes(normalize(word)));
}
