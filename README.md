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
- Email/password sign-up and sign-in backed by Amazon Cognito (with email verification codes and automatic token refresh).
- Private wishlists with an optional "things to avoid" note — visible only to the person who drew you.
- Undirected (mutual) and directed (one-way) off-limits rules managed by the organizer before the draw.
- Constrained draw with swap avoidance and actionable Hall-violation errors naming the conflicting group when no valid draw exists.
- Interactive animated envelope screen that reveals only your own recipient and wishlist.
- Minimal-change dropout repair when someone leaves or is removed, notifying only affected givers (or resetting cleanly to `open` when no repair exists).
- Full local dev mode with in-memory storage and dev sign-in — no AWS account required to run or test.

## Quick start (local, no AWS needed)

Requires **Node.js 22+** (Node 24 matches the Lambda runtime) and `npm`.

```bash
cd backend
npm install
npm test      # runs the node:test suite (30 tests)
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
| Sign-in | Amazon Cognito User Pool | Accounts, email confirmation, JWT tokens |
| API | API Gateway HTTP API | Public endpoint with Cognito JWT authorizer, CORS, and throttling |
| Logic | AWS Lambda (Node.js 24, arm64) | Single function running the internal transport-neutral router |
| Data | Amazon DynamoDB (on-demand) | Single-table storage with encryption at rest and PITR |
| Logs | CloudWatch Logs | Lambda output and errors |

### Key design choices

- **One Lambda with an internal router:** single cold-start path, single deployment unit, minimal IAM surface.
- **Transport-neutral router and service:** identical business logic runs in Lambda, unit tests, and the local dev server.
- **Repository interface (`repo-memory.js` / `repo-dynamo.js`):** fast offline tests and local development without AWS.
- **Single-table DynamoDB with no GSIs:** every access pattern is a key lookup or prefix query on one partition key.
- **Zero-framework frontend:** static HTML/CSS/JS calling Cognito directly via `fetch` with `textContent` rendering everywhere to prevent XSS.

## Project layout

```text
template.yaml            AWS SAM template: Cognito, HTTP API, Lambda, DynamoDB
samconfig.toml           SAM CLI defaults
amplify.yml              Amplify Hosting build config (appRoot: frontend)
backend/
  package.json           ESM package, scripts, AWS SDK & esbuild devDependency
  src/handlers/api.js    Lambda entry point (reads Cognito JWT claims)
  src/lib/draw.js        Pure bipartite matching draw & dropout repair
  src/lib/service.js     Domain rules, validation, and privacy enforcement
  src/lib/router.js      Transport-neutral routes and error mapping
  src/lib/repo-dynamo.js DynamoDB repository (conditional updates, batched retries)
  src/lib/repo-memory.js In-memory repository for tests and local mode
  src/lib/errors.js      Structured HTTP/domain error helpers
  src/lib/ids.js         UUID and readable join-code generators
  test/                  node:test suites (draw, service, repo-dynamo)
frontend/
  index.html             Static HTML shell
  styles.css             Pine/berry/snow theme and envelope animation
  app.js                 Hash router, Cognito auth, screens, envelope reveal
  config.js              Runtime config stub (overwritten by Amplify at build time)
  gen-config.js          Generates config.js from Amplify environment variables
scripts/
  local-server.js        Serves frontend + /api locally with in-memory store
```

### Everyday commands

| Task | Command |
| --- | --- |
| Run backend tests | `cd backend && npm test` |
| Run locally | `cd backend && npm run dev` |
| Run on a custom port | `PORT=9000 npm run dev` |
| Validate SAM template | `cfn-lint template.yaml` |
| Build for AWS | `sam build` |
| Deploy to AWS | `sam deploy --guided` (first time), then `sam deploy` |

### Configuration

The backend reads a single environment variable, `TABLE_NAME` (set by `template.yaml`).

The frontend reads `window.CONFIG` from `frontend/config.js`:

| Key | Meaning |
| --- | --- |
| `apiUrl` | Base URL of the HTTP API (no trailing slash) |
| `region` | AWS region of the Cognito user pool |
| `clientId` | Cognito app client ID |
| `devAuth` | `true` only when served by `scripts/local-server.js` |

On Amplify, `frontend/gen-config.js` generates `config.js` at build time from `API_URL`, `COGNITO_REGION`, and `USER_POOL_CLIENT_ID`.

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

- Assignments are stored one item per giver; no endpoint returns the full draw, including for the organizer.
- Wishlists are returned only to the owner or the person who drew them.
- Draw and dropout responses return only counts (`participants` / `reassigned`), never who changed.
- Concurrency-sensitive transitions (`open -> drawing -> drawn`, `drawn -> repairing -> drawn|open`) use conditional writes (`repo.transition`).
- User-supplied text is always rendered via `textContent` (never `innerHTML`).

### Known limits

- Privacy is enforced at the application layer; an AWS admin with direct DynamoDB read access can inspect table items. Field-level KMS encryption is a natural hardening step.
- The organizer can see rules they created, which reveals who *cannot* be their match (never who *is*).
- Joining is blocked after the draw; adding someone late requires a full redraw.
- The draw is randomized and unpredictable in practice, though not strictly uniform over all valid matchings.
- Cognito's default email sender is limited to ~50 emails/day; connect Amazon SES for larger groups.
- Password reset UI and group deletion are not yet implemented.
- Local `Dev id:name` auth exists strictly inside `scripts/local-server.js` and is never accepted by the Lambda handler.

## Data model (DynamoDB single table)

| `pk` | `sk` | Holds |
| --- | --- | --- |
| `GROUP#<id>` | `META` | `name`, `budget`, `currency`, `exchangeDate`, `organizerId`, `joinCode`, `status`, `drawVersion`, `resetReason` |
| `GROUP#<id>` | `MEMBER#<userId>` | `displayName`, `wishlist { items, note }`, `joinedAt` |
| `GROUP#<id>` | `RULE#<a>~<b>` | `a`, `b`, `directed` |
| `GROUP#<id>` | `ASSIGN#<giverId>` | `recipientId`, `version`, `notice` |
| `JOIN#<code>` | `META` | `groupId` |
| `USER#<userId>` | `GROUP#<id>` | `groupId`, `groupName`, `joinedAt` |

Status values: `open`, `drawing`, `drawn`, `repairing`.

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

Errors return JSON `{ code, message, details? }`. Notable codes: `NO_VALID_DRAW` (422), `TOO_FEW` (422), `DRAW_ALREADY_RUN` (409), `BUSY` (409), `ORGANIZER_CANNOT_LEAVE` (409), `FORBIDDEN` (403).

## Testing

```bash
cd backend
npm test
```

30 automated tests using `node:test`:

- **`draw.test.js`:** validity across 200 seeds, swap avoidance, 3-cycle, directed rules, Hall violation diagnostics, dropout repair correctness and minimal changes, 500-person scale benchmark.
- **`service.test.js`:** privacy of assignments and wishlists, organizer-only actions, rules across 40 redraws, impossible-rule errors, dropout repair and reset fallback, input validation, router auth/error handling.
- **`repo-dynamo.test.js`:** request shapes for conditional updates, `putIfAbsent` conflict handling, 25-item batch chunking with retry of unprocessed items, and query pagination using a fake document client.

Note: automated tests do not cover the browser UI or live AWS services — see the deployment smoke test below.

## Deploy to AWS

Expect ~45–60 minutes for a first-time setup. Everything except Amplify Hosting is provisioned from `template.yaml` via AWS SAM.

### 1. Prepare account and tools

1. Avoid using the root account for daily work — create an IAM Identity Center user (recommended) or MFA-protected IAM admin user.
2. Add a small monthly AWS Budgets alert (e.g. $5 USD).
3. Choose a region that supports Cognito, Lambda, DynamoDB, and Amplify (examples use `ap-south-1`).
4. Install **AWS CLI v2**, **AWS SAM CLI**, and **Node.js 22+**, then authenticate:

```bash
aws --version && sam --version && node --version
aws configure sso      # or: aws configure
aws sts get-caller-identity
```

### 2. Test and deploy the backend

```bash
cd backend && npm install && npm test && cd ..
sam build
sam deploy --guided
```

Suggested prompts:

| Prompt | Value |
| --- | --- |
| Stack Name | `secret-santa-sorted` |
| AWS Region | `ap-south-1` |
| FrontendOrigin | `http://localhost:8787` (updated after Amplify deploy) |
| Confirm changes before deploy | `y` |
| Allow SAM CLI IAM role creation | `y` |
| Disable rollback | `n` |
| Save arguments to `samconfig.toml` | `y` |

Inspect the stack outputs:

```bash
aws cloudformation describe-stacks --stack-name secret-santa-sorted \
  --query "Stacks[0].Outputs" --output table
```

Save `ApiUrl`, `UserPoolId`, `UserPoolClientId`, and `Region`. The DynamoDB table uses `DeletionPolicy: Retain` so deleting the stack does not wipe data.

### 3. Smoke-test the API

```bash
API=<ApiUrl>
CLIENT=<UserPoolClientId>
POOL=<UserPoolId>

# Expect 401 without token
curl -i "$API/groups"

# Create a confirmed test user and fetch an ID token
aws cognito-idp sign-up --client-id "$CLIENT" --username test1@example.com \
  --password 'Test1234x' --user-attributes Name=name,Value=Tester
aws cognito-idp admin-confirm-sign-up --user-pool-id "$POOL" --username test1@example.com
TOKEN=$(aws cognito-idp initiate-auth --client-id "$CLIENT" --auth-flow USER_PASSWORD_AUTH \
  --auth-parameters USERNAME=test1@example.com,PASSWORD='Test1234x' \
  --query AuthenticationResult.IdToken --output text)

# Expect [] and then { groupId, joinCode }
curl -s -H "Authorization: $TOKEN" "$API/groups"
curl -s -X POST -H "Authorization: $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"Smoke test","budget":500}' "$API/groups"
```

### 4. Host the frontend on AWS Amplify

**Option A — Git-connected (recommended):**

1. Push this repository to GitHub (or GitLab/Bitbucket).
2. In the Amplify console, select **Create new app → Host web app**, connect your repo and `main` branch.
3. Enable monorepo mode with app root `frontend` (Amplify picks up `amplify.yml`).
4. Add environment variables:
   - `API_URL` — `ApiUrl` output (no trailing slash)
   - `COGNITO_REGION` — e.g. `ap-south-1`
   - `USER_POOL_CLIENT_ID` — `UserPoolClientId` output
5. Deploy and note the generated domain (e.g. `https://main.d1a2b3c4d5.amplifyapp.com`).

**Option B — Manual CLI zip upload:**

```bash
cd frontend
API_URL=<ApiUrl> COGNITO_REGION=ap-south-1 USER_POOL_CLIENT_ID=<UserPoolClientId> node gen-config.js
zip -r ../site.zip . -x gen-config.js
cd ..

APP=$(aws amplify create-app --name secret-santa-sorted --query app.appId --output text)
aws amplify create-branch --app-id "$APP" --branch-name main
aws amplify create-deployment --app-id "$APP" --branch-name main > deploy.json
curl -T site.zip -H 'Content-Type: application/zip' "$(node -pe 'require("./deploy.json").zipUploadUrl')"
aws amplify start-deployment --app-id "$APP" --branch-name main --job-id "$(node -pe 'require("./deploy.json").jobId')"
aws amplify get-app --app-id "$APP" --query app.defaultDomain --output text
```

### 5. Update CORS to match your Amplify URL

```bash
sam deploy --parameter-overrides FrontendOrigin=https://main.<defaultDomain>
```

Match the exact origin (`https`, no trailing slash). Repeat if you attach a custom domain.

### 6. End-to-end verification

1. Open the Amplify URL and create accounts with real emails you can read.
2. Confirm with the 6-digit Cognito code and sign in.
3. Create an exchange, join with at least 3 accounts, add a rule, and run the draw.
4. Open each account's envelope, then remove one participant and verify remaining matches stay valid.

## Cost and security checklist

- **Pay-per-use:** Lambda, API Gateway HTTP API, DynamoDB on-demand, Cognito, and Amplify keep costs minimal for small groups; HTTP API throttling is capped at `25 req/s` (`burst 50`).
- **CORS:** restricted strictly to `FrontendOrigin`.
- **Auth & IAM:** every route requires a valid Cognito ID token; the Lambda execution role only has CRUD access to its own DynamoDB table.
- **Data protection:** DynamoDB encryption at rest and point-in-time recovery (PITR) are enabled.
- **Frontend:** no secrets are stored client-side; run `npm audit` in `backend/` periodically.

## Operations and troubleshooting

- **Logs:** CloudWatch log group `/aws/lambda/secret-santa-sorted-ApiFunction-...` (search `"Unhandled error"`).
- **Log retention:** set CloudWatch retention (e.g. 30 days) so logs aren't retained indefinitely.
- **Updates:** run tests, then `sam build && sam deploy` for backend; `git push` (or re-upload zip) for frontend.

| Symptom | Likely cause and fix |
| --- | --- |
| Browser CORS error | `FrontendOrigin` does not match the exact site origin; redeploy Step 5 |
| Every API call returns 401 | Wrong token type or `clientId`; API expects a Cognito **ID token** |
| Confirmation email missing | Check spam or Cognito's daily limit; confirm manually with `admin-confirm-sign-up` |
| `Wrong email or password` for new user | Account unconfirmed or password misses policy (8+ chars, upper, lower, number) |
| API returns 500 | Check CloudWatch Lambda logs for `"Unhandled error"` |
| `sam build` fails on esbuild | Run `npm install` inside `backend/` |
| Amplify build fails (`Missing environment variable`) | Set `API_URL`, `COGNITO_REGION`, and `USER_POOL_CLIENT_ID` in Amplify |
| Blank page | Open DevTools console — empty `config.js` means `gen-config.js` didn't run |

## Teardown

```bash
sam delete --stack-name secret-santa-sorted
aws amplify delete-app --app-id <APP>
```

The DynamoDB table is retained intentionally; delete it manually in the DynamoDB console when you no longer need the data.

## Roadmap

- Email notifications when a draw completes or repairs (Amazon SES)
- Field-level KMS encryption of `recipientId` so table readers cannot see assignments
- "Do not repeat last year" rule import
- Anonymous Q&A messaging between giver and recipient
- Password reset flow in the UI
