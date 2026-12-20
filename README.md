# Secret Santa, Sorted

A serverless gift exchange app for friends in different cities. Set a budget, share wishlists privately, enforce off-limits pairs, and patch late dropouts with minimal reassignments — without revealing who drew whom.

Built on **AWS Amplify**, **Amazon Cognito**, **API Gateway HTTP API**, **AWS Lambda (Node.js 24, arm64)**, and **Amazon DynamoDB**, with a zero-dependency vanilla JavaScript frontend and an AWS SAM infrastructure template.

## Why this project exists

Running a remote Secret Santa is easy until you hit the two hard parts:

1. **Constrained drawing:** keeping couples, housemates, or last year's matches from drawing each other — and giving a clear diagnostic when the rules make a draw impossible.
2. **Private late dropouts:** repairing the draw after someone leaves with the fewest possible changes, while ensuring no endpoint (not even for the organizer) exposes the full set of assignments.

## Features

- Create exchanges with a name, budget, currency, and optional exchange date.
- Share a 6-character join code (ambiguity-free alphabet) or direct invite link.
- Sign-up and sign-in on Amazon Cognito's hosted pages (authorization code flow with PKCE): email verification, password reset and optional authenticator-app MFA. Passwords never reach this app.
- Private wishlists with an optional "things to avoid" note — visible only to the person who drew you.
- Undirected (mutual) and directed (one-way) off-limits rules managed by the organizer before the draw.
- Constrained draw with swap avoidance and actionable Hall-violation errors naming the conflicting group when no valid draw exists.
- Interactive animated envelope screen that reveals only your own recipient and wishlist.
- Minimal-change dropout repair when someone leaves or is removed, notifying only affected givers (or resetting cleanly to `open` when no repair exists).
- Assignments are encrypted (per-group AES-GCM keys wrapped by AWS KMS), draws are switched on atomically, and exchanges delete themselves after the event. Organizers can delete an exchange and anyone can delete their account.
- Full local dev mode with in-memory storage and dev sign-in — no AWS account required to run or test.

## Quick start (local, no AWS needed)

Requires **Node.js 22+** (Node 24 matches the Lambda runtime) and `npm`.

```bash
cd backend
npm install
npm test      # runs the node:test suite (78 tests)
npm run dev   # starts http://localhost:8787
```

Open `http://localhost:8787` and sign in with any name. Open a private/incognito window to act as a second participant. Local data lives in memory and resets when the server stops.

Quick end-to-end walkthrough:

1. Sign in as `Asha`, start an exchange, and copy the invite link.
2. Open three private windows, sign in as three different names, and join using the link.
3. Back as `Asha`, add a rule and run the draw.
4. In each window, click **Open my draw** to open your envelope.

## Architecture

| Piece | Service | Purpose |
| --- | --- | --- |
| Website | AWS Amplify Hosting | Serves `frontend/` over HTTPS |
| Sign-in | Amazon Cognito User Pool + hosted sign-in domain | Accounts, email confirmation, password reset, optional MFA, JWT tokens (authorization code + PKCE) |
| API | API Gateway HTTP API | Public endpoint with Cognito JWT authorizer, CORS, API-wide and join-route throttling |
| Logic | AWS Lambda (Node.js 24, arm64) | Single function running the internal transport-neutral router |
| Data | Amazon DynamoDB (on-demand) | Single-table storage with encryption at rest, PITR and TTL expiry |
| Encryption | AWS KMS | Wraps per-group data keys; only the API function's role may use the key |
| Logs | CloudWatch Logs | Lambda output and errors |

### Key design choices

- **One Lambda with an internal router:** single cold-start path, single deployment unit, minimal IAM surface.
- **Transport-neutral router and service:** identical business logic runs in Lambda, unit tests, and the local dev server.
- **Repository interface (`repo-memory.js` / `repo-dynamo.js`):** fast offline tests and local development without AWS.
- **Single-table DynamoDB with no GSIs:** every access pattern is a key lookup or prefix query on one partition key.
- **Zero-framework frontend:** static HTML/CSS/JS with `textContent` rendering everywhere to prevent XSS. Three.js is vendored in `frontend/vendor` (no bundler, no runtime CDN), which is what makes a strict Content-Security-Policy possible.
- **Versioned, atomic draws:** every draw or repair writes a complete new set of encrypted assignments, then switches `activeVersion` in one conditional write.
- **Hosted sign-in:** Cognito's pages handle passwords, reset and MFA; the app only starts the PKCE flow and keeps a short-lived ID token in `sessionStorage`.

## Project layout

```text
template.yaml            AWS SAM template: Cognito + hosted sign-in, HTTP API, Lambda, DynamoDB, KMS, IAM role
samconfig.toml           SAM CLI defaults
amplify.yml              Amplify Hosting build config (appRoot: frontend) and security headers
backend/
  package.json           ESM package, scripts, AWS SDK, esbuild and jsdom devDependencies
  src/handlers/api.js    Lambda entry point (reads Cognito JWT claims, wires KMS and Cognito adapters)
  src/lib/draw.js        Pure bipartite matching draw & dropout repair
  src/lib/service.js     Domain rules, validation, privacy, versioned draws, deletion, retention
  src/lib/crypto.js      Envelope encryption (KMS data keys, AES-256-GCM) plus a local stand-in
  src/lib/identity.js    Cognito user deletion adapter
  src/lib/router.js      Transport-neutral routes and error mapping
  src/lib/repo-dynamo.js DynamoDB repository (conditional updates, counters, batched retries)
  src/lib/repo-memory.js In-memory repository for tests and local mode
  src/lib/errors.js      Structured HTTP/domain error helpers
  src/lib/ids.js         UUID and readable join-code generators
  test/                  node:test suites (draw, service, hardening, crypto, repo-dynamo, frontend-app, frontend-build)
frontend/
  index.html             Static HTML shell with the import map for three.js
  styles.css             Pine/berry/snow theme and envelope animation
  app.js                 Hash router, PKCE sign-in, screens, gift reveal
  stage/                 Three.js scene
  vendor/                Vendored three.js and add-ons (committed; created by scripts/vendor-three.mjs)
  config.js              Runtime config stub (overwritten by Amplify at build time)
  build-lib.js           Build helpers: config, Content-Security-Policy, vendor check
  gen-config.js          Run by Amplify: writes config.js, adds the CSP, checks vendor files
e2e/                     Playwright browser tests (not yet run)
scripts/
  local-server.js        Serves frontend + /api locally with in-memory store
  vendor-three.mjs       Copies three.js and the needed add-ons into frontend/vendor
  amplify-custom-headers.yml  Security headers for manual Amplify uploads
```

### Everyday commands

| Task | Command |
| --- | --- |
| Run backend tests | `cd backend && npm test` |
| Run locally | `cd backend && npm run dev` |
| Run on a custom port | `PORT=9000 npm run dev` |
| Validate SAM template | `cfn-lint template.yaml` |
| Check vendored three.js | `node -e "import('./frontend/build-lib.js').then(m => console.log(m.missingVendorFiles('frontend')))"` |
| Recreate `frontend/vendor` | `node scripts/vendor-three.mjs [version]` |
| Browser tests | `cd e2e && npm install && npm run install-browser && npm test` |
| Build for AWS | `sam build` |
| Deploy to AWS | `sam deploy --guided` (first time), then `sam deploy` (repeat your parameters) |

### Configuration

The backend reads `TABLE_NAME`, `KMS_KEY_ID` and `USER_POOL_ID` (all set by `template.yaml`) and refuses to start if the last two are missing.

The frontend reads `window.CONFIG` from `frontend/config.js`:

| Key | Meaning |
| --- | --- |
| `apiUrl` | Base URL of the HTTP API (no trailing slash) |
| `authDomain` | Cognito hosted sign-in address (the `AuthDomain` stack output) |
| `clientId` | Cognito app client ID |
| `devAuth` | `true` only when served by `scripts/local-server.js` |

On Amplify, `frontend/gen-config.js` generates `config.js` at build time from `API_URL`, `COGNITO_DOMAIN` and `USER_POOL_CLIENT_ID`, adds a Content-Security-Policy with those exact addresses (`DISABLE_CSP=1` turns it off), and fails the build with a readable message if `frontend/vendor` is incomplete.

## How the draw works

A draw is a **perfect matching in a bipartite graph**. Each participant appears on both the giver side and the recipient side, with edges for every allowed gift (excluding self-gifts and off-limits rules).

### Initial draw (`drawAssignments`)

- Uses **Kuhn's augmenting-path algorithm** with cryptographically secure shuffling of givers and candidate recipients before each attempt.
- Because maximum matching size does not depend on traversal order, the first failure to match a giver proves no valid draw exists.
- On failure, the search tree identifies a subset of participants whose combined allowed recipients are smaller than the subset itself (a **Hall violation**), and their names are included in the error message.
- Retries up to 200 times to avoid two-person swaps (`A -> B` and `B -> A`); if rules make swaps unavoidable, a valid swap draw is accepted.
- Every generated draw passes `validateAssignment` before being written to the database.

### Late dropout repair (`repairAfterLeave`)

- Removing a participant leaves two unmatched sides: the orphaned giver (who had the leaver) and the orphaned recipient (whom the leaver had).
- The direct pairing between those two is attempted first, changing only **1 assignment**.
- Otherwise, a single augmenting path is searched from the orphaned giver so only givers along that path change.
- If no repair exists or fewer than 3 people remain, assignments are cleared and the group resets to `open` with a clear `resetReason`.

## Privacy model and limits

### Enforced guarantees

- Assignments are stored one item per giver and draw version, with the recipient encrypted (AES-256-GCM, per-group key wrapped by KMS, bound to group and giver). Reading the table shows ciphertext only; only the API function's role may use the KMS key.
- No endpoint returns the full draw, including for the organizer. Wishlists are returned only to the owner or the person who drew them.
- Draw and dropout responses return only counts (`participants` / `reassigned`), never who changed.
- A draw or repair is invisible until it is complete: a new version is written, then switched on with one conditional write. A failed attempt leaves the previous draw intact, and a lock older than 60 seconds is rolled back automatically.
- Concurrency-sensitive transitions (`open -> drawing -> drawn`, `drawn -> repairing -> drawn|open`, `-> deleting`) use conditional writes (`repo.transition`).
- Wrong join codes are limited (10 per user per 15 minutes, then HTTP 429), and `POST /groups/join` has its own API throttle.
- Passwords are entered only on Cognito's hosted pages; the app keeps a short-lived ID token in `sessionStorage` and no refresh token.
- Data does not outlive its purpose: exchanges expire 30 days after the exchange date (120 days after creation without a date), organizers can delete an exchange, and anyone can delete their account.
- User-supplied text is always rendered via `textContent` (never `innerHTML`), and a strict Content-Security-Policy backs that up.

### Known limits

- The API itself decrypts assignments on request, so a bug in it, or a compromised function role, exposes them. Administrators can change the KMS key policy to grant themselves access; CloudTrail records that.
- The organizer can see rules they created, which reveals who *cannot* be their match (never who *is*).
- Joining is blocked after the draw; adding someone late requires a full redraw.
- The draw is randomized and unpredictable in practice, though not strictly uniform over all valid matchings.
- Cognito's default email sender is limited to ~50 emails/day; connect Amazon SES for larger groups.
- API Gateway HTTP APIs cannot use AWS WAF directly. Put CloudFront with a WAF web ACL in front if you need it (see `docs/AWS_GUIDE.md`).
- Local `Dev id:name` auth exists strictly inside `scripts/local-server.js` and is never accepted by the Lambda handler.
- Nothing here has been run against real AWS or in a real browser yet; see Testing.

## Data model (DynamoDB single table)

| `pk` | `sk` | Holds |
| --- | --- | --- |
| `GROUP#<id>` | `META` | `name`, `budget`, `currency`, `exchangeDate`, `organizerId`, `joinCode`, `status`, `activeVersion`, `drawVersion`, `dataKeyWrapped`, `versionCounter`, `lockedAt`, `prevStatus`, `resetReason`, `ttl` |
| `GROUP#<id>` | `MEMBER#<userId>` | `displayName`, `wishlist { items, note }`, `joinedAt`, `ttl` |
| `GROUP#<id>` | `RULE#<a>~<b>` | `a`, `b`, `directed`, `ttl` |
| `GROUP#<id>` | `ASSIGN#<version>#<giverId>` | `giverId`, `recipientEnc`, `version`, `notice`, `noticeAt`, `ttl` |
| `JOIN#<code>` | `META` | `groupId`, `ttl` |
| `USER#<userId>` | `GROUP#<id>` | `groupId`, `groupName`, `joinedAt`, `ttl` |
| `THROTTLE#<userId>` | `JOIN#<window>` | `count`, `ttl` |

Status values: `open`, `drawing`, `drawn`, `repairing`, `deleting`.

## API reference

All routes require a Cognito ID token in the `Authorization` header (or `Dev <id>:<name>` in local mode).

| Method and path | Who | Purpose |
| --- | --- | --- |
| `POST /groups` | anyone | Create an exchange; returns `{ groupId, joinCode }` |
| `GET /groups` | anyone | List your exchanges |
| `POST /groups/join` | anyone | Join with `joinCode` and `displayName` |
| `GET /groups/{id}` | member | Group metadata, member list, your wishlist (plus `rules` for organizer) |
| `PUT /groups/{id}/wishlist` | member | Save your wishlist (`items`, `note`) |
| `POST /groups/{id}/rules` | organizer | Add a rule `{ a, b, directed }` (only while `open`) |
| `DELETE /groups/{id}/rules/{ruleId}` | organizer | Remove a rule (only while `open`) |
| `POST /groups/{id}/draw` | organizer | Run the draw; pass `{ force: true }` to redraw |
| `GET /groups/{id}/my-draw` | member | Retrieve your recipient and their wishlist |
| `DELETE /groups/{id}/members/{memberId}` | self or organizer | Leave or remove; patches the draw if already drawn |
| `DELETE /groups/{id}` | organizer | Delete the exchange for everyone |
| `DELETE /me` | anyone | Delete your account (leave exchanges, delete ones you organize, delete your sign-in) |

Errors return JSON `{ code, message, details? }`. Notable codes: `NO_VALID_DRAW` (422), `TOO_FEW` (422), `DRAW_ALREADY_RUN` (409), `BUSY` (409), `ORGANIZER_CANNOT_LEAVE` (409), `PARTIAL_DELETE` (409), `TOO_MANY_ATTEMPTS` (429), `FORBIDDEN` (403).

## Testing

```bash
cd backend
npm test
```

78 automated tests using `node:test`:

- **`draw.test.js`:** validity across 200 seeds, swap avoidance, 3-cycle, directed rules, Hall violation diagnostics, dropout repair correctness and minimal changes, 500-person scale benchmark.
- **`service.test.js`:** privacy of assignments and wishlists, organizer-only actions, rules across 40 redraws, impossible-rule errors, dropout repair and reset fallback, input validation, router auth/error handling.
- **`hardening.test.js`:** no plaintext recipient in the table, ciphertext tamper detection, KMS key reuse and caching, failed draws/repairs leave the old draw intact, crash after the switch, stale-lock rollback, simultaneous draws, version pruning, exchange and account deletion (including partial failure), retention rule, join limiter.
- **`crypto.test.js`:** envelope encryption, binding to group and giver, KMS calls with a fake client, Cognito deletion adapter.
- **`repo-dynamo.test.js`:** request shapes for conditional updates, compare-and-set, counters, batching and pagination using a fake client.
- **`frontend-app.test.js`:** the real `frontend/app.js` in jsdom: PKCE flow, callback and state checks, expiry, safe rendering, account deletion, local mode.
- **`frontend-build.test.js`:** Amplify build helpers (config, CSP, vendor check) and a lint for code a strict CSP would block.

Browser tests (Playwright, desktop and phone sizes) are in `e2e/` and have not been run yet. Automated tests do not cover layout, 3D rendering, or live AWS services; the AWS guide has a manual checklist.

## Deploy to AWS

The full walkthrough is **[docs/AWS_GUIDE.md](docs/AWS_GUIDE.md)** (about 60 to 90 minutes the first time). In short:

1. Prepare an account and tools (AWS CLI v2, SAM CLI, Node.js 22+), and add a budget alert.
2. `cd backend && npm install && npm test`, make sure `frontend/vendor` is committed and complete, then `sam build && sam deploy --guided`. Choose a unique `AuthDomainPrefix` and accept `CAPABILITY_NAMED_IAM`.
3. Smoke-test with the CLI (no token is refused, the KMS key is locked down, TTL is on, wrong join codes are limited).
4. Host `frontend/` on Amplify with `API_URL`, `COGNITO_DOMAIN` and `USER_POOL_CLIENT_ID`, then redeploy the stack with `FrontendOrigin=https://<your-amplify-domain>` so CORS and the sign-in return address match.
5. Try it end to end with real accounts.

Upgrading from the first version? Read the last section of the guide first: old draws are not readable by the new code.

## Cost and security checklist

- **Pay-per-use:** Lambda, API Gateway, DynamoDB on-demand, Cognito and Amplify cost very little for small groups. The KMS key is the one fixed cost (about 1 USD per month). Check current pricing and keep a budget alert.
- **CORS and sign-in:** restricted to `FrontendOrigin`; the hosted sign-in only returns to that address.
- **Auth and IAM:** every route needs a valid Cognito ID token; one named Lambda role has only the DynamoDB, KMS and `AdminDeleteUser` access it needs.
- **Data protection:** encryption at rest, PITR, per-group encryption of assignments, automatic expiry.
- **Abuse limits:** API-wide throttle (`ApiRateLimit` / `ApiBurstLimit`), tighter join route limit, per-user wrong-code limiter.
- **Browser:** exact-origin Content-Security-Policy, HSTS, no framing, no referrer. No secrets client-side. Run `npm audit` in `backend/` now and then.
- **Privacy notice:** `docs/PRIVACY_POLICY_DRAFT.md` is a starting point (not legal advice).

## Operations and troubleshooting

Logs, backups, updates and a symptom table (redirect mismatch, CSP blocks, missing vendor files, 429s, KMS access errors and more) are in **[docs/AWS_GUIDE.md](docs/AWS_GUIDE.md)**. Set CloudWatch log retention (for example 30 days) so logs are not kept forever.

## Teardown

```bash
sam delete --stack-name secret-santa-sorted
aws amplify delete-app --app-id <APP>
```

This removes the API, Lambda, role, Cognito pool and users, and schedules the KMS key for deletion in 7 days. The DynamoDB table is retained on purpose; its assignments become unreadable once the key is gone. Delete the table in the DynamoDB console when you are sure.

## Roadmap

- Email notifications when a draw completes or repairs (Amazon SES)
- CloudFront with AWS WAF in front of the API
- Staging and production stacks deployed from GitHub Actions (OIDC), with alarms and structured logs
- "Do not repeat last year" rule import
- Anonymous Q&A messaging between giver and recipient
- Organizer transfer and late joiners without a full redraw

