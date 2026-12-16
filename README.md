# Screenless

**A voice-first workspace that builds the screen as you speak.**

[Try Screenless](https://screenless.computer) · [Burn the Chat](https://www.burnthechat.com/) · Wildcard

Ask for a recipe and Screenless gives you ingredients to check off and steps you can advance by voice. Change the serving size and the same card updates. Ask for a shopping list alongside it and you can work with both.

## A one-minute demo

Sign in on the [live site](https://screenless.computer) and allow microphone access. Hold **Space** or the microphone button while speaking, then release. No connected apps are required for this walkthrough.

1. **“Give me a 20-minute paneer bhurji recipe for two.”** Check off the ingredients you already have.
2. **“Make this recipe for four.”** See the quantities change in place.
3. **“Next step.”** Move through the instructions hands-free.
4. **“Make a shopping list for this recipe on a separate card.”** Say **“Show all cards”** to compare them, then **“Focus the recipe”** to get back to cooking.

Select a passage to ask a question about just that part. Press **⌘Z** or **Ctrl+Z** to undo an edit. Press **Escape** to cancel a hold.

## How OpenUI powers the workspace

Screenless turns each answer into an OpenUI Lang program. A `Scene` describes how the answer fits into the current workspace.

| Part | What it does |
| --- | --- |
| [Component library](src/lib/library.ts) | Extends OpenUI with interactive components such as [Recipe](src/lib/recipe.tsx), [Compare](src/lib/compare.tsx) and [TravelOptions](src/lib/travel-options.tsx). |
| [LangGraph agent](src/agent.ts) | Builds the prompt from the [generated component spec](src/generated/spec.json) and calls the tools available for that request. |
| [Answer renderer](src/screen/answer.tsx) | Renders the program as interactive React components on the board. |
| [Spatial commands](src/screen/spatial-command.ts) | Resolves references like “the card on the left” against the visible layout. |

## Run locally

Use Node.js 26 and npm 12.

```sh
git clone https://github.com/ThinkWithNikhil/screenless-buildathon.git
cd screenless-buildathon
npm ci
cp .env.example .env
chmod 600 .env
```

Edit the private `.env` file. Keep `APP_ID` unique to your local workspace. Set `THESYS_API_KEY` for [OpenUI Gateway](https://console.thesys.dev/keys) and `OPENAI_API_KEY` for speech. Configure [OpenAI BYOK](https://www.openui.com/docs/gateway/byok) in the same Thesys organization. Check [model selection](src/server/intelligence.ts) for the models your account needs. Live transcription, inference and search may incur charges.

```sh
npm run dev
```

Open [127.0.0.1:3000](http://127.0.0.1:3000). `LOCAL_DEV_AUTH=1` skips login in local development. Keep the server on loopback and never expose it through a tunnel. Restart after changing the environment. The [health endpoint](http://127.0.0.1:3000/api/health) checks configuration presence. It cannot verify provider access.

## Verify without live credentials

```sh
npm run generate
npm run lint
npm run typecheck
npm test
npm run build:worker
npm run test:worker
```

The last two commands build the Cloudflare Worker, run a deployment dry run and exercise the bundle locally with simulated providers. For a visual test, run `node tests/motion-bench.mjs` and open the printed file with `?journey&reset` appended. The test harness uses the real interface with simulated speech and network responses.

## Services and privacy

- OpenAI processes voice audio. OpenUI Cloud stores workspace requests, answers and tool results. The browser stores the current board, saved items and preferences.
- Connected apps are optional. Use your own Composio project. Review the permissions for each provider. Adding an event to a calendar requires a separate confirmation.
- Hosted customer accounts use Better Auth, Cloudflare D1 and Google OAuth or Resend email codes. The public snapshot uses `screenless.example.com` and a placeholder D1 ID. Before hosting, configure your own origin, routes, database, migrations and provider credentials. Scheduled Home updates also need a Worker schedule.
- The bundled Allo fonts include the [SIL Open Font License](src/app/allo/OFL.txt).

This repository is a standalone buildathon snapshot. Its build and test commands do not publish to the live site.
