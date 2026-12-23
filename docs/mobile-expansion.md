# Mobile and Twilio expansion

The coaching brain lives on the shared Node server. Web, Chrome, mobile, and telephony clients all speak the same WebSocket protocol at `/ws`.

## Protocol

1. Connect to `wss://<host>/ws` (or `ws://` locally).
2. Send `hello` with an explicit `clientType`:
   - `"mobile-app"` for React Native, iOS, or Android
   - `"twilio-stream"` for a Twilio Media Streams worker
3. Start a session:

```json
{
  "type": "session.start",
  "clientType": "mobile-app",
  "mode": "live-mic",
  "state": "PA",
  "contactId": "12345",
  "contactName": "Paul Nguyen"
}
```

4. If `state` is `PA`, wait for the all-party consent banner and send `consent.acknowledge` before any transcript.
5. Stream finalized speech as:

```json
{
  "type": "transcript.utterance",
  "sessionId": "<id>",
  "text": "I'm not in any big hurry",
  "speaker": "lead",
  "isFinal": true
}
```

6. Render `coaching.card` payloads. Honor `complianceAction` values `log-dnc`, `respect-representation`, and `refer-to-agent`.
7. On hangup, send `session.stop` and write the returned post-call checklist into Follow Up Boss: disposition, motivation, timeline, destination, representation status, next action and date.

## React Native / iOS / Android

- Use the device speech recognizer or a streaming ASR SDK.
- Keep audio on device; send text utterances, not raw audio, unless you add a server ASR path later.
- Reuse `@unify/shared` types. Do not fork coaching rules into the app.
- Show the red Pennsylvania banner before capture. New Jersey stays one-party with the informational note.
- Team identity on any spoken prompt: Unify Real Estate Team, brokered by eXp Realty. Team line: (609) 757-9647.

## Twilio Media Streams

- A small worker accepts Twilio's bidirectional stream, runs ASR (optional `DEEPGRAM_API_KEY`), and opens `/ws` with `clientType: "twilio-stream"`.
- Map Twilio call SID to `sessionId`.
- Apply the same PA consent gate before forwarding transcripts.
- Never quote valuation or commission in any automated prompt; coaching cards already refer those questions to the assigned agent.

## What not to rebuild

Playbook CRUD (`/api/playbooks`), consent (`/api/consent/:state`), and demo scripts (`/api/demo-scripts`) are already shared. A new client only needs UI, capture, and the WebSocket messages above.
