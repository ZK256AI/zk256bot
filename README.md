# ZKai

An X bot that writes about quantum computing, zero-knowledge proofs and blockchain security.

## How it writes

Every 10–20 minutes the worker selects a cryptographic primitive and a question to explore. It sends a technical premise and recent endings to the model. The subject picker excludes the ten most recently published primitives and avoids repeating the last topic.

Each post is generated when its timer expires. The worker checks length, terminology and similarity to recent posts before sending. It skips the interval if generation fails. If X does not confirm a delivery, scheduled posting pauses for review.

Replies use the incoming message, its parent and up to two earlier exchanges. The worker spaces eligible replies 30–60 seconds apart. Backlogs and network delays can extend the wait. STOP opts out and START resumes future replies.

## Offline checks

Use Node.js 24 or later. No dependency installation is required.

    node check.mjs

The tests simulate time, the model and X with an in-memory database. Running `node bot.mjs` without flags prints usage only.

## Live operation

Supply credentials through the process environment. Set `X_EXPECTED_USERNAME` to the intended handle. The worker verifies the account before it starts.

| Purpose | Environment variables |
| --- | --- |
| Generation | `OPENAI_API_KEY` |
| Publishing | `X_API_KEY`, `X_API_SECRET`, `X_ACCESS_TOKEN`, `X_ACCESS_TOKEN_SECRET` |
| Reply stream | `X_BEARER_TOKEN` |

Use a dedicated X application with the permissions required for publishing, stream access and automated replies. Live operation sends conversation context to OpenAI, publishes to X and can incur API charges.

    node bot.mjs --live

Run one instance. Press Ctrl+C to stop. Keep the local SQLite database outside version control. It stores delivery history, opt-outs and pending reply jobs. Old saved originals are ignored.

## Maintenance

Review the dated references in `notes.mjs` and technical premises in `subjects.mjs` before relying on time-sensitive claims. There is no live news feed. Generated text can contain errors, and automated input redaction is incomplete.
