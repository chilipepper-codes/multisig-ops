# Runbook: the live signer

The owner's procedures for the live signer of
[ADR-003](decisions/003-signer-build.md). Only the owner runs them, from their
own machine. What the cloud project holds and who may do what in it:
[infra/signer/README.md](../infra/signer/README.md).

**Nothing here has been run against a real Google project.** The commands come
from Google's and Pulumi's documentation. A step marked **(to confirm)** rests
on something the documentation does not settle: if it goes otherwise, stop and
have the step corrected. A step marked **(app)** depends on the creation screen
of portfolio-tools, or on the import endpoints built beside this runbook.

- [Every session](#every-session)
- [First deploy](#first-deploy)
- [Build and push the image](#build-and-push-the-image)
- [Deploy](#deploy)
- [Test the alerts](#test-the-alerts)
- [Create the wallet](#create-the-wallet)
- [Change the signer's configuration](#change-the-signers-configuration): list a
  token, add a destination, change a budget or a fee ceiling
- [Freeze](#freeze)
- [Break-glass](#break-glass)
- [When an alert fires](#when-an-alert-fires)
- [The deploy identity](#the-deploy-identity)

The order before any real money: first deploy, test the alerts, create the
wallet, rehearse break-glass, small round trip.

## Every session

Needs Node 22, `corepack`, Docker with buildx, `gcloud`, `jq` and the Pulumi
CLI (3.283.0, the version of the program's SDK).

```sh
export PROJECT=example-signer-project REGION=europe-west1
export SIGNER="signer@$PROJECT.iam.gserviceaccount.com"
export PULUMI_BACKEND_URL="gs://$PROJECT-pulumi-state"
gcloud auth login                       # for gcloud and docker
gcloud config set project "$PROJECT"
gcloud auth application-default login   # for Pulumi
```

**The wallet's key**, once it is pinned ([Create the wallet](#create-the-wallet),
step 6). Every command on the key in this runbook uses these three, never a
name typed by hand: a wallet started again in a second crypto key is not in
`trading`, and a freeze of `trading` would leave it working. From the
repository's root, on the commit that is deployed:

```sh
export KEY_VERSION="$(jq -er '.accounts[] | select(.id == "trading") | .kmsKeyVersion' signer/config/live.json)"
export KEY="${KEY_VERSION%/cryptoKeyVersions/*}"
export WALLET="$(jq -er '.accounts[] | select(.id == "trading") | .address' signer/config/live.json)"
echo "$KEY_VERSION"; echo "$WALLET"
```

Expected: a full key version name (`projects/…/cryptoKeys/…/cryptoKeyVersions/N`)
and an address. Compare the address with the wallet you funded, on an
explorer. `trading` in these lines is the account's name in the
configuration, not the key's. These lines read a file and ask nothing of
Google: in an emergency they are all that comes before [Freeze](#freeze).

Then, when there is no hurry, that this key version is that wallet's:

```sh
(cd signer && pnpm install --frozen-lockfile && pnpm exec tsc -p tsconfig.scripts.json &&
  BREAK_GLASS_ACCESS_TOKEN="$(gcloud auth print-access-token)" \
    node dist/tools/scripts/pinned-key.js --config config/live.json)
```

Expected: `trading: projects/… gives 0x…, the address the configuration pins`.
It reads the key's public key and signs nothing. If it names another address,
the configuration on this machine is not the wallet's: stop, and find the
deployed one before any command on the key.

At the end of every session, whatever happened in it:

```sh
gcloud auth application-default revoke
gcloud auth revoke
```

Expected: both say the credentials are revoked. Until then a copy of them is on
the disk, and it can sign with the wallet's key.

## First deploy

1. **Create the project**, in the console, from the account of
   [The deploy identity](#the-deploy-identity). Attach billing. Nothing else
   runs in it. Then set up the shell as in [Every session](#every-session).
2. **Switch on what Pulumi itself needs.**

   ```sh
   gcloud services enable serviceusage.googleapis.com cloudresourcemanager.googleapis.com storage.googleapis.com
   ```

3. **Create the bucket for Pulumi's state**, versioned and closed to the public.

   ```sh
   gcloud storage buckets create "$PULUMI_BACKEND_URL" --location="$REGION" \
     --uniform-bucket-level-access --public-access-prevention
   gcloud storage buckets update "$PULUMI_BACKEND_URL" --versioning
   ```

4. **Create the stack.** Pulumi asks for a passphrase: make a long one and keep
   it in the password manager. It encrypts the phone number and the e-mail.

   ```sh
   cd infra/signer
   pnpm install --frozen-lockfile && pnpm gate
   cp Pulumi.example.yaml Pulumi.live.yaml
   pulumi stack init live
   ```

   Expected: the gate passes, then `Created stack 'live'`.
5. **Fill in `Pulumi.live.yaml`**: the project, the region, the engine's service
   account, one `nodeEndpoints` entry per chain. For this first deploy, delete
   the `version` lines, `imageDigest` and `configFile`: there is no secret value
   and no image yet. Then the two addresses, typed when asked, so that they
   stay out of the shell's history:

   ```sh
   pulumi config set --secret signer:alertPhoneNumber
   pulumi config set --secret signer:alertEmail
   ```

   Expected: both show as `secure:` in the file. Keep a copy of the file with
   the passphrase; git ignores it.
6. **Apply.**

   ```sh
   pulumi up
   ```

   Read the preview before `yes`. Expected: resources to create only, and no
   Cloud Run service. A failure that says an API is not enabled yet is
   Google's delay: wait two minutes and run it again.
7. **Verify the phone.** SMS delivers nothing until this is done.

   ```sh
   CHANNEL="$(pulumi stack output alertPhoneChannel)"
   verify() { curl -sS -X POST -H "Authorization: Bearer $(gcloud auth print-access-token)" \
     -H "x-goog-user-project: $PROJECT" -H 'content-type: application/json' \
     "https://monitoring.googleapis.com/v3/$CHANNEL:$1" -d "$2"; }
   verify sendVerificationCode '{}'
   verify verify '{"code":"THE CODE RECEIVED"}'
   ```

   Expected: `{}`, an SMS with a code, then the channel with
   `"verificationStatus": "VERIFIED"`.
8. **Put each node endpoint in its secret.** The value is typed, not shown, and
   has no newline at its end.

   ```sh
   read -rs ENDPOINT
   printf %s "$ENDPOINT" | gcloud secrets versions add signer-node-base --data-file=-
   unset ENDPOINT
   ```

   Expected: `Created version [1]`. Write that number as `version` in
   `Pulumi.live.yaml`. Use an endpoint key made for the signer alone.
9. **Check who has access.**

   ```sh
   gcloud projects get-iam-policy "$PROJECT"
   ```

   Expected: `roles/owner` for your account only; `ledgerReadWrite` for the
   signer, with its condition; Google's service agents
   (`…gserviceaccount.com` under `roles/….serviceAgent`). **No `roles/editor`.**
   If a default account (`…-compute@developer.gserviceaccount.com`) has it,
   remove it:

   ```sh
   gcloud projects remove-iam-policy-binding "$PROJECT" --role=roles/editor --member="serviceAccount:THE ACCOUNT"
   ```

10. **Check that the ledger is closed.**

    ```sh
    curl -sS "https://firestore.googleapis.com/v1/projects/$PROJECT/databases/(default)/documents/any/any"
    ```

    Expected: an error with status `PERMISSION_DENIED` **(to confirm)**. A
    document, or "not found", means that the database answers strangers: stop.

There is no service yet. It starts with the wallet's creation
([Create the wallet](#create-the-wallet)), because its configuration names the
wallet's key.

## Build and push the image

The image holds the code **and** the configuration file, so its digest pins
both. The owner builds it; no build service has access.

1. **Take the reviewed code.** `git status --short` shows nothing but, if it is
   kept out of git, `signer/config/live.json`. `git log -1` is the merged commit
   you mean to run.
2. **Check it.**

   ```sh
   cd signer
   pnpm install --frozen-lockfile && pnpm gate
   node --input-type=module -e '
     import { readFileSync } from "node:fs";
     import { parseConfig } from "./dist/config.js";
     parseConfig(JSON.parse(readFileSync("config/live.json", "utf8")));
     console.log("the configuration is valid");'
   ```

   Expected: the gate passes, then `the configuration is valid`. An error names
   the field.
3. **Build and push.**

   ```sh
   gcloud auth configure-docker "$REGION-docker.pkg.dev"
   IMAGE="$REGION-docker.pkg.dev/$PROJECT/signer/signer"
   TAG="$(git rev-parse --short HEAD)-$(date +%Y%m%d%H%M)"
   SOURCE_DATE_EPOCH=0 docker buildx build --platform linux/amd64 --provenance=false \
     --output "type=image,name=$IMAGE:$TAG,push=true,rewrite-timestamp=true" \
     --metadata-file /tmp/signer-image.json .
   grep containerimage.digest /tmp/signer-image.json
   ```

   Expected: `sha256:` and 64 characters. Built again from the same files it is
   the same digest: that is how a second machine can check the first. If Docker
   refuses the output type, run
   `docker buildx create --name signer --driver docker-container --use` once.
   The tag is only a label, and never reused: the registry refuses to move one.

## Deploy

1. In `infra/signer/Pulumi.live.yaml`, set `signer:imageDigest` to the digest and
   `signer:configFile: config/live.json`. Note the digest it replaces: it is the
   way back.
2. **If the signer is frozen, stop.** A deploy can undo it ([Freeze](#freeze)).
3. ```sh
   cd infra/signer && pulumi up --refresh
   ```

   Expected: only the change you mean. Anything else in the preview was changed
   outside this program: answer `no` and find out who did it.
4. The signer checks its configuration and its keys before it answers. If the
   deploy fails, its logs say why, in one line:

   ```sh
   gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="signer"' --freshness=15m --limit=20
   ```

   The revision before keeps serving **(to confirm)**.
5. Expected: the alert "a new revision of the service" within minutes, by SMS and
   by e-mail. **If it does not come, treat the alerts as broken** and go to
   [Test the alerts](#test-the-alerts).
6. A stranger is refused:

   ```sh
   curl -sS -o /dev/null -w '%{http_code}\n' "$(pulumi stack output serviceUrl)/v1/accounts/trading"
   ```

   Expected: `403`.

To go back, put the previous digest and deploy again.

## Test the alerts

Once after the first deploy, and after any change to `alerts.ts`. This is the
only proof that Google's log entries look as its pages say **(to confirm)**.
Wait for each message before the next step: a policy sends at most one every
five minutes, and Google stops at 20 a day for each.

| Alert | How to raise it |
|---|---|
| Permissions changed | `gcloud iam service-accounts create alert-test`, then `gcloud iam service-accounts delete "alert-test@$PROJECT.iam.gserviceaccount.com"` |
| Permissions changed, on a bucket | `gcloud storage buckets add-iam-policy-binding "$PULUMI_BACKEND_URL" --member="serviceAccount:$SIGNER" --role=roles/storage.legacyBucketReader`, then the same with `remove-iam-policy-binding` |
| The ledger written | In the console, Firestore: create a document in a collection `alert-test`, then delete it |
| A key, a version or an import job created or changed | Comes with [Create the wallet](#create-the-wallet), and with the [Freeze](#freeze) rehearsal: disabling a version and enabling it again each send one |
| New revision | Comes with [Deploy](#deploy) |
| The alerts or the logs changed | Comes with the first deploy, which creates the alerts, and with the SMS channel's verification. Later: `gcloud logging sinks create alert-test "storage.googleapis.com/${PULUMI_BACKEND_URL#gs://}" --log-filter='severity>=EMERGENCY'`, then `gcloud logging sinks delete alert-test` |
| A signature by another identity | Comes with the [Break-glass](#break-glass) rehearsal |
| A token for the signer's account | `gcloud auth print-access-token --impersonate-service-account="$SIGNER" > /dev/null`. It may be refused: your account is not granted this. Whether a refused attempt is logged was not read **(to confirm)**. If no message comes, the alert is unproved, not broken |

Expected for each: an SMS and an e-mail within minutes. If one does not come,
look for the entry it should have matched:

```sh
gcloud logging read 'logName:"cloudaudit.googleapis.com"' --freshness=30m --limit=50 \
  --format='table(timestamp, protoPayload.serviceName, protoPayload.methodName, protoPayload.authenticationInfo.principalEmail)'
```

An entry that is there with another method name means that the filter is wrong:
the wallet is not funded until it is fixed.

Check once that the signer's own work raises nothing: after its first signature,
no "ledger written" and no "signature" alert.

## Create the wallet

The signer can import a key only between steps 1 and 7.

1. **Open the window and name the key.** In `Pulumi.live.yaml`:

   ```yaml
   signer:walletKeys:
     - trading
   signer:walletCreation: trading
   ```

2. **Write the signer's configuration**, `signer/config/live.json`, from
   `signer/config/test-instance.example.json`:
   - `instance`: `live`; `firestore`: your project and `(default)`;
   - `audience`: `pulumi stack output serviceUrl`;
   - `callers`: the engine's service account, the same as in `Pulumi.live.yaml`;
   - each chain's `nodeEndpointSecret`: the secret's name;
   - the account, in the shape it has while it is being created: `id`, `kind`,
     `chains`, and `kmsCryptoKey` set to the key's name from
     `pulumi stack output walletCryptoKeys`. No `address`, no `kmsKeyVersion`.
3. **[Build and push](#build-and-push-the-image), then [Deploy](#deploy).**
   Expected in the preview: the service, the key ring's policy `key-ring`
   changed to hold the import job's role, and a changed policy on the key. Expected on the phone: "permissions
   changed", "a new revision". Wait five minutes for the grants to take effect.
4. **(app) Create the wallet in the app.** The import job takes a few minutes
   to be ready and expires after three days. The app shows the seed once: write
   it on paper, then repeat the words it asks for. Expected: the app ends on
   "imported", with an address and a key version. Expected on the phone: "a key,
   a key version or an import job was created or changed".

   | The app says | Do |
   |---|---|
   | `import-failed` | Start the creation again in the app. The next version has a higher number |
   | `import-rejected` | KMS refused, and nothing was made. Usually a grant not yet in effect: wait, send again |
   | `import-outcome-unknown`, still after a few minutes | It is never sent again. See "Start again in a new key" below |
   | `key-version-not-usable` | The version is disabled or destroyed, and not by this procedure: stop and find out who did it |

5. **Check the address yourself.** Put the seed in an ordinary wallet, on a
   device you trust with it, and compare every character of its first address
   with the one the app shows. If they differ, stop: do not fund it. Remove the
   seed from that wallet afterwards. The seed on paper is the last way out.

   The signer's read of the account must also say `importedByThisSigner: true`.
   `false` means the signer does not know that it made this version: its
   request got no answer, or someone else imported one. The key's audit log
   names who did:

   ```sh
   gcloud logging read 'protoPayload.methodName:"ImportCryptoKeyVersion"' --freshness=7d \
     --format='table(timestamp, protoPayload.authenticationInfo.principalEmail, protoPayload.resourceName, protoPayload.status.code)'
   ```

   Expected: one entry without an error code, by `$SIGNER`, at the time of
   your creation. With that and the address equal to the seed's, it is your
   import: go on. Another account, or a second entry: stop, and start again in
   a new key with a new seed.
6. **Pin the key.** In `config/live.json`, replace `kmsCryptoKey` with

   ```json
   "address": "0x… the address you just checked",
   "kmsKeyVersion": "projects/…/cryptoKeyVersions/N"
   ```

   Copy the key version **as the signer reports it**: `N` is not always 1, and
   the key is not always `trading`. Then set the key's three variables
   ([Every session](#every-session)) and check that it is the only usable one:

   ```sh
   gcloud kms keys versions list --key="${KEY:?}"
   ```

   Expected: `$KEY_VERSION` `ENABLED`, and no other in that state.
7. **Close the window.** Delete the `signer:walletCreation` line, then
   [build and push](#build-and-push-the-image) and [deploy](#deploy). Expected
   in the preview: the key ring's policy `key-ring` back to empty, and the
   key's policy back to one role. Then check it:

   ```sh
   gcloud kms keyrings get-iam-policy signer --location="$REGION"
   gcloud kms keys get-iam-policy "${KEY:?}"
   ```

   Expected: no binding on the ring; on the key, `walletKeySign` for the signer
   and nothing else.
8. **[Rehearse break-glass](#break-glass)** on this wallet.
9. **Small round trip, before funding** (ADR-002 D26). Send a small amount in.
   Send it back out from the app to a listed destination. Expected: it arrives,
   and no "signature by another identity" alert comes. Only then fund the wallet.

**Start again in a new key.** For an import whose outcome stays unknown:

1. Add a name to the list, and point the window at it. Keep the first name:
   removing it asks Pulumi to destroy a protected key, and fails.

   ```yaml
   signer:walletKeys:
     - trading
     - trading-2
   signer:walletCreation: trading-2
   ```

2. `pulumi up`, then set `kmsCryptoKey` in `config/live.json` to the new key,
   build, deploy, and go on from step 4. Make a **new** seed; destroy the paper
   of the first.
3. If a version shows up later in the first key, destroy it:
   `gcloud kms keys versions destroy N --key=THE_ABANDONED_KEY --keyring=signer --location="$REGION"`.
   It is not `$KEY`. Read the key's name twice.
4. From here on the wallet is in the new key. Nothing below names a key: after
   step 6, set the key's three variables again
   ([Every session](#every-session)) and [rehearse the freeze](#freeze) on it.

## Change the signer's configuration

One way for all of them: edit `signer/config/live.json`, have the change read
like code, [build and push](#build-and-push-the-image), [deploy](#deploy). The
app cannot change any of it. Units are the chain's: wei for fees, whole dollars
for the budget.

**List a token.** A listed token spends no budget: its trades are checked
against its pool's price, so a wrong pool is the risk.

1. Take the token's address from its issuer, and the pool's from the exchange's
   own page. Check both in the chain's explorer, and that the pool holds these
   two tokens. Never take either from the app or from a message.
2. Add to the chain's `listedTokens`:

   ```json
   { "token": "0x…", "otherAsset": "0x…", "pool": { "kind": "aerodrome-v2", "pool": "0x…" }, "toleranceBps": 100 }
   ```

   The other pools are `{ "kind": "uniswap-v2", "pair": "0x…" }` and
   `{ "kind": "uniswap-v4", "quoter": "0x…", "fee": 3000, "tickSpacing": 60, "hooks": "0x…" }`.
   `toleranceBps` is how far under the signer's own quote a trade may go: 100
   is 1%.
3. Build and deploy. Then one small buy and one small sale from the app.
   Expected: both signed.

**Add a destination.** An address on this list can receive everything the
wallet holds, with no other check.

1. Read the address on the device that owns it (the hardware wallet's screen),
   not from the clipboard. On an exchange, check that it takes deposits on this
   chain.
2. Add it to the chain's `destinations`. Compare every character again in the
   diff.
3. Build and deploy. Send a small amount first. Expected: it arrives.

**Change a budget.** `budget.dollars` is the most the wallet may spend on
unlisted tokens in any `budget.windowSeconds`. It is what a compromised app can
lose you in one window. The spending already in the ledger still counts.

**Change a fee ceiling.** `tradeMaxFeePerGasWei` and `tradeMaxGas` bound trades,
`wayOutMaxFeePerGasWei` and `wayOutMaxGas` bound withdrawals, cancels and
revokes. The signer refuses to start unless a way out's ceiling is at least 110%
of the trade's. A way out blocked by its ceiling today is not a reason to deploy
in a hurry: use [Break-glass](#break-glass).

**Change a node endpoint.** Add a version to its secret (first deploy, step 8),
set its number as `version`, `pulumi up`. Then disable the old one:
`gcloud secrets versions disable N --secret=signer-node-base`.

## Freeze

This stops the live wallet at the key. It is not the trading freeze of ADR-003
section 6b, which is a flag in the ledger and not built yet.

**If in doubt, do both, at once, and think after.** Freezing loses nothing.

The commands take the wallet's key from `$KEY_VERSION` and `$KEY`
([Every session](#every-session)): three lines that read the configuration,
with no network. They stop with an error if the variables are not set.

```sh
# A. The wallet's key version stops working, for everybody.
gcloud kms keys versions disable "${KEY_VERSION:?set the key's variables first}"
# B. The signer loses its permission on the wallet's key.
gcloud kms keys remove-iam-policy-binding "${KEY:?set the key's variables first}" \
  --member="serviceAccount:$SIGNER" --role="projects/$PROJECT/roles/walletKeySign"
```

| | A. Disable the version | B. Revoke the signer |
|---|---|---|
| Stops | Every signature: the signer, break-glass, a thief with your account (**who, as Owner, can enable it again**) | The signer only |
| Takes | Usually up to a minute; "in exceptional cases … several hours" | Usually about two minutes, "potentially 7 minutes or longer" |
| Break-glass still works | No | Yes |
| Undone by a deploy | No | **Yes, by `pulumi up --refresh`** |
| If someone undoes it | The `key-or-import-job-change` alert | The `permission-change` alert |

Google recommends the second to cover the delay of the first.

**Check that it is the wallet that is frozen, and not a key beside it.** This
looks at every key of the ring, whatever the variables say:

```sh
for key in $(gcloud kms keys list --keyring=signer --location="$REGION" --format='value(name)'); do
  gcloud kms keys versions list --key="$key" --format='table[no-heading](name, state)'
  gcloud kms keys get-iam-policy "$key"
done
echo "the wallet is in: $KEY_VERSION"
gcloud logging read 'protoPayload.methodName=~"AsymmetricSign$"' --freshness=30m --limit=20 \
  --format='table(timestamp, protoPayload.authenticationInfo.principalEmail, protoPayload.status.code)'
```

Expected: no version `ENABLED` in any key, the wallet's own shown `DISABLED`;
no binding on any key; no signature after the freeze without an error code.
A version still `ENABLED`, in any key: disable it by the name the list
printed, `gcloud kms keys versions disable THE_NAME_AS_PRINTED`, and only then
ask why it was there.

**What neither stops:** a transaction already signed. It can land until its
nonce is used or its deadline passes. The seed also still works.

**While it is frozen**, the ways out through the signer stop too, and so does
[Break-glass](#break-glass). **Do not deploy:** `pulumi up` gives the signer
its permission back (B). If something has to be deployed while frozen (an
alert put back), do it only once the check above shows the wallet's version
`DISABLED`, and run B again straight after.

**To take the funds out while frozen: with the seed, never by undoing the
freeze.** Enabling the key again to sign with break-glass would give it back
to whoever made you freeze: revoking the signer takes minutes, nothing here
proves that it has taken effect, and a deploy undoes it. So a frozen key
stays frozen until the incident is over.

1. Take a device that never held this Google account, this repository or the
   signer's project: a hardware wallet, or a phone or computer wiped for this.
2. Restore the seed on it. Check that its first address is `$WALLET`.
3. Send everything to a wallet whose key was never on your usual machine,
   what is worth most first. A transaction the signer signed before the
   freeze may land first and use a nonce: if a transfer is refused for its
   nonce, send it again. To close a nonce without moving anything, send 0 to
   the wallet itself at that nonce with a higher fee.
4. The seed has now left its paper. When the incident is over, make a new
   wallet ([Create the wallet](#create-the-wallet)) instead of unfreezing
   this one.

**To undo**, only once you know what happened and it is over (after an alert
that was not you: the last paragraph of [When an alert fires](#when-an-alert-fires)):

```sh
gcloud kms keys versions enable "${KEY_VERSION:?}"
gcloud kms keys add-iam-policy-binding "${KEY:?}" \
  --member="serviceAccount:$SIGNER" --role="projects/$PROJECT/roles/walletKeySign"
cd infra/signer && pulumi up --refresh
```

Expected: the last command finds nothing to change. The "permissions changed"
and "a key … was created or changed" alerts fire. Then a small withdrawal
from the app. Expected: signed.

**Rehearse it**, before the wallet is funded, and again after any
"Start again in a new key":

- **On the test key, with the wallet in a second crypto key.** On the test
  instance, start the wallet again in a new key once, on purpose, so that its
  key is not the first one. Set the variables, freeze, run the check, undo.
  Expected: the version disabled is the one in the second key, and the check
  shows no version `ENABLED` in either. This is the case a name typed from
  memory gets wrong.
- **On the live wallet**, in whichever key it is: the same four steps.
  Expected on the phone: "a key … was created or changed" twice (disabled,
  enabled) and "permissions changed" twice.

## Break-glass

Signs one transaction with the wallet's key, from your own account, without the
signer: for when the signer is down, or refuses a way out, **and nothing is
suspected**. **None of the signer's rules apply**: no destination list, no
budget, no fee ceiling. It signs and does not send.

**Not while frozen.** It needs the key version enabled, and a frozen key is
not enabled again to move funds: those leave with the seed
([Freeze](#freeze)).

**The permission.** If your account is Owner of the project, it can already sign
(ADR-003 section 12), and there is nothing to grant or take away: skip steps 1
and 6. Otherwise it needs the grant for as long as you use it.

1. **Grant** (an account that is not Owner; on the test key too). For the live
   key:

   ```sh
   gcloud kms keys add-iam-policy-binding "${KEY:?}" \
     --member="user:YOU@example.com" --role="projects/$PROJECT/roles/walletKeySign"
   ```

   On the test key, in the dev project, that role does not exist: use
   `roles/cloudkms.signerVerifier`, with that project's names. Expected: the
   "permissions changed" alert, on the live project. Wait two minutes.
2. **Get the numbers** from a node or an explorer you trust: the wallet's next
   nonce (its count of sent transactions, unless you replace a stuck one), and
   today's fees. A plain transfer takes 21000 gas, a token transfer usually less
   than 100000.
3. **Sign.**

   ```sh
   cd signer
   pnpm install --frozen-lockfile && pnpm exec tsc -p tsconfig.scripts.json
   BREAK_GLASS_ACCESS_TOKEN="$(gcloud auth print-access-token)" node dist/tools/scripts/break-glass.js \
     --key-version "${KEY_VERSION:?}" \
     --address "${WALLET:?}" --chain-id 8453 --nonce 12 \
     --to 0xWHERE_IT_GOES --value-wei 1000000000000000 \
     --gas 21000 --max-fee-per-gas-wei 50000000 --max-priority-fee-per-gas-wei 1000000
   ```

   For a token, `--to` is the token, `--value-wei` is 0, and add
   `--transfer-recipient 0xWHERE_IT_GOES --transfer-amount AMOUNT`, in the
   token's smallest unit.

   It stops by itself if the key does not give the wallet's address. Otherwise
   it shows the transaction: **compare every character of the recipient**, then
   type `sign`. Expected: a hash, then one line starting with `0x02`.
4. **Send that line**, from any node or an explorer's "broadcast transaction"
   page. Whoever has it can send it, and only as it is. Expected: the hash
   shown in step 3, then mined.
5. **The alert must come**: "a signature asked by an identity that is not the
   signer". That is the point of it. If it does not come, a thief's signature
   would not raise one either: do not fund the wallet until it does.
6. **Take the grant away** (if step 1 gave it): the command of step 1 with
   `remove-iam-policy-binding`. Expected, from
   `gcloud kms keys get-iam-policy "$KEY"`: the signer alone.
7. End the [session](#every-session).

**The rehearsal**, twice before the wallet is funded:

- **On the test key**, on a testnet, in the dev project. The alerts are in
  the live project only, so none comes: this one is for the commands.
- **On the live wallet**, with a small amount, to a destination of yours. The
  alert comes.

Afterwards the signer goes on by itself: the chain counts the nonces. An order
that was waiting at the nonce you used pauses, and says so.

## When an alert fires

**First question: did I just do this?** Your own deploys, grants and rehearsals
raise them. If the time and the account in the entry are not yours, and for the
first two always, **[Freeze](#freeze) first, read after**:

```sh
gcloud logging read 'logName:"cloudaudit.googleapis.com" AND (protoPayload.methodName:"Sign" OR protoPayload.methodName:"Set" OR protoPayload.methodName:"Create" OR protoPayload.methodName:"Update" OR protoPayload.methodName:"Commit" OR protoPayload.methodName:"Write")' \
  --freshness=2h --limit=100 \
  --format='table(timestamp, protoPayload.serviceName, protoPayload.methodName, protoPayload.authenticationInfo.principalEmail, protoPayload.requestMetadata.callerIp)'
```

| Alert | It means | If it was not you |
|---|---|---|
| `signature-by-another-identity` | Someone other than the signer asked the wallet's key to sign. Expected only in break-glass. A refused request may raise it too | Someone has your account, or was given the permission. Freeze with **A**: B does not stop them. They can undo A, so move the funds with the seed at once, then recover the account |
| `ledger-write-by-another-identity` | The ledger was changed from outside: the budget can be reset, or a nonce's record removed. Nothing you do by procedure raises it, except its test | Freeze. The ledger cannot be trusted. Compare what it holds with the chain before you undo |
| `key-or-import-job-change` | A key, a key version or an import job was created or changed: new key material, **a disabled version enabled again (the freeze undone)**, a version scheduled for destruction (the wallet's key gone when the delay ends), or one restored. Expected while a wallet is created, and when you freeze with A or undo it | Freeze again with A and B. Look at the versions of every key: the check under [Freeze](#freeze). One scheduled for destruction is restored with `gcloud kms keys versions restore`. The signer signs only with the version its configuration pins, so a new one alone moves nothing: it shows that someone is inside |
| `permission-change` | A grant, a service account, a role, or a new API. Expected in a deploy that changes grants, and in the steps above | Undo the grant, then freeze. Compare `gcloud projects get-iam-policy "$PROJECT"` with the first deploy's step 9 |
| `alerting-or-logging-change` | An alert, a channel, a log sink, an exclusion or a log bucket was created, changed or removed: someone may be silencing the others. Expected in a deploy that changes `alerts.ts`, and when a channel is verified | Freeze. Then `cd infra/signer && pulumi preview --refresh` shows what differs from the program, and changes nothing. Putting it back takes `pulumi up --refresh`, which also gives the signer its permission back: run it only once the freeze's check shows the wallet's version `DISABLED`, and run B of the freeze again straight after |
| `token-for-the-signer-account` | Someone asked Google for a token, or a signature, in the name of the signer's service account. With it they are the signer to the key and to every other log. Never expected: the service gets its token from Cloud Run, not this way **(to confirm on the first deploy; if the service itself raises it, the alert is changed, not ignored)** | Freeze with A. Read who asked: `gcloud logging read 'protoPayload.serviceName="iamcredentials.googleapis.com"' --freshness=1h --format='table(timestamp, protoPayload.authenticationInfo.principalEmail, protoPayload.methodName)'`. Then find the grant that let them: the service account's own policy, and the project's, folder's and organisation's |
| `new-revision` | Something was deployed on Cloud Run: it can sign anything. Expected in each deploy | Freeze with A and B. Then compare the image: `gcloud run revisions list --service=signer --region="$REGION"` and the digest in `Pulumi.live.yaml` |

After any that was not you: sign out every session of the Google account, change
its password, check its security keys, and only then undo the freeze.

**Look once a month all the same, and after any doubt**: the removal of the
`alerting-or-logging-change` alert itself may not be delivered, and a change
that Google does not record as Admin Activity raises nothing.

```sh
gcloud logging read 'logName:"cloudaudit.googleapis.com" AND (protoPayload.serviceName="monitoring.googleapis.com" OR protoPayload.serviceName="logging.googleapis.com")' --freshness=31d
cd infra/signer && pulumi preview --refresh
```

Expected: only your deploys in the first, no change in the second.

## The deploy identity

The account that deploys can make the signer sign anything (ADR-003 section 12).
In order of value:

1. **A Google account for this project only**, on a device used for nothing
   else, and never signed in on the daily machine. The daily account has no role
   in the project.
2. **In a Cloud Identity organisation** (the free edition is enough) on a domain
   you hold, with the Google Cloud session length set to one hour, and a
   security key asked at each sign-in. Without an organisation
   that length cannot be set.
3. **A hardware security key as the only second factor.** Two of them, one kept
   elsewhere. No SMS, no prompt on a phone.
4. **Revoke at the end of each session** ([Every session](#every-session)).
5. **The alerts, from the first day**, on a phone and a mailbox that this account
   does not control.

Kept in the password manager: Pulumi's passphrase, and a copy of
`Pulumi.live.yaml`. Losing them loses no funds, but the stack then has to be made
again and the existing resources imported into it.
