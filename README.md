# Unify Live Call Coach

Web-first, mobile-ready real-time ISA coaching for Sharif Hatab's Unify Real Estate Team, brokered by eXp Realty (NJ & PA).

## What it does

- Live Coach dashboard with NJ/PA consent, four Demo Mode scenarios, and Live Mic Mode
- Deterministic coaching cards from APG frameworks, rewritten to Unify SOPs
- Playbook Manager with JSON persistence
- Chrome Manifest V3 side panel for Follow Up Boss
- Shared WebSocket protocol for future mobile and Twilio clients

## Run locally

```bash
npm install
npm run build
npm start
```

Open [http://127.0.0.1:8787](http://127.0.0.1:8787). Health: `/health`.

Demo Mode, Live Mic Mode, and the Follow Up Boss side panel work with **zero API keys**. The extension reads the open Follow Up Boss contact from the page. Coaching uses the saved playbooks by default. When `OPENAI_API_KEY` or `ANTHROPIC_API_KEY` is set, a verified Follow Up Boss embedded session or a team admin can receive a short AI-refined say-line. `DEEPGRAM_API_KEY` is used only for the gated transcription endpoint.

## Vercel

Set these environment variables on the Vercel project:

- `DATABASE_URL` — Postgres for playbooks, coaching sessions, and rate limits
- `FUB_EMBEDDED_APP_SECRET` — Follow Up Boss embedded app secret
- `TEAM_ADMIN_PASSWORD` — playbook editor sign-in
- `SESSION_SECRET` — signs the HttpOnly session cookie
- `OPENAI_API_KEY` and/or `ANTHROPIC_API_KEY` — optional short say-line refinement
- `DEEPGRAM_API_KEY` — optional server transcription

`FUB_API_KEY` is not used.

## Chrome extension

```bash
npm run build -w apps/extension
```

Load unpacked `apps/extension/dist` in Chrome, open Follow Up Boss, and dock the side panel.

The published coach for this app is [https://unify-call-coach.apps.grok.bot](https://unify-call-coach.apps.grok.bot). The side panel uses that address by default, and the Backend URL field can point it at a local server instead. When coaching is active, the panel sends the open Follow Up Boss contact name and id, plus the recognized call lines, to that same coach so it can return the advice card. It does not send those details anywhere else.

## Tests

```bash
npm test
npm run typecheck
```

## Compliance

- DNC / stop / remove me: end politely and log Do Not Contact in FUB
- Signed or listed: respect representation and exit
- Never quote value, CMA, cash-offer comparisons, or commission
- Public brand: Unify Real Estate Team, brokered by eXp Realty · (609) 757-9647
