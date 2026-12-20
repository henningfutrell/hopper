# Signing in — realms

How people sign in to the hopper UI. A **realm** is one way of checking who signs in: GitHub (through
the hopper's app; every hopper has it), an LDAP or Active Directory directory, OpenID Connect, SAML, or an
auth gateway in front of the hopper that has already signed people in. Signing in with GitHub also
connects it: that is the GitHub the person's jobs work through (issue #214). The realms are an
ordered list, each on or off, managed in **Settings → Sign-in**; a change works at once. Beside them:
the one-time login code and no sign-in. The design and its reasons: `docs/design.md` "Sign-in: realms".

Every way of signing in ends the same: a **UI session** with a **UI role**, acting for one **user**
(issue #158). Sessions, roles and logout behave the same whichever realm signed the user in.

- [Pick a setup](#pick-a-setup)
- [Managing sign-in in Settings](#managing-sign-in-in-settings) · [Realm settings](#realm-settings) · [Sign-in from the environment](#sign-in-from-the-environment) · [The sign-in config from the CLI](#the-sign-in-config-from-the-cli)
- [No sign-in](#no-sign-in) · [No bootstrap login](#no-bootstrap-login) · [LDAP realm](#ldap-realm) · [Behind an auth gateway](#behind-an-auth-gateway)
- [UI roles and role rules](#ui-roles-and-role-rules)
- [Who signs in as which user](#who-signs-in-as-which-user)
- [The sign-in origin and a public URL](#the-sign-in-origin-and-a-public-url)
- [Identity providers](#identity-providers): [Google](#google) · [Microsoft Entra ID](#microsoft-entra-id-oidc) ·
  [Okta](#okta-oidc) · [Auth0](#auth0) · [Keycloak](#keycloak-oidc) · [GitHub](#github) ·
  [SAML (any)](#saml-any-identity-provider) · [Entra SAML](#microsoft-entra-id-saml) ·
  [Okta SAML](#okta-saml) · [Keycloak SAML](#keycloak-saml)
- [Sessions and logout](#sessions-and-logout)
- [Troubleshooting](#troubleshooting)

## Pick a setup

| setup | what to do |
|---|---|
| One person, one machine | Nothing: sign in with GitHub, which every hopper offers ([GitHub](#github)). The first person to sign in with GitHub is the admin. There is [no bootstrap login](#no-bootstrap-login). |
| One person, a few devices on a home LAN | `HOPPER_LAN_NAMES` / `HOPPER_LAN_PEERS` (`docs/design.md` "Reaching the UI across the LAN") and device links. |
| Behind a proxy or network that already decides who gets in | [No sign-in](#no-sign-in), with a role. Everyone who reaches the UI acts with that role. |
| A few people, no directory or identity provider | A [GitHub](#github) realm: each person signs in with their own GitHub account. Or [local accounts](#local-accounts): the hopper's own accounts, an email and a password or a passkey. |
| A company directory (OpenLDAP, Active Directory, FreeIPA) | An [LDAP realm](#ldap-realm): people sign in with their directory username and password; directory groups grant roles. |
| Behind an auth gateway that signs people in (Envoy Gateway with OIDC, oauth2-proxy, …) | A [gateway realm](#behind-an-auth-gateway): the gateway signs people in and forwards their token; the hopper checks the token, gives roles by its claims, and asks nobody to sign in. |
| People whose work is on GitHub (the hopper's main way) | Nothing: every hopper has the [GitHub realm](#github). People sign in with a device code through the hopper's app, the first of them becomes admin, and that connection is what their jobs work through. Role rules name everyone after by username or id. |
| A team, or anyone reaching it over the internet | A reverse proxy with TLS, `HOPPER_PUBLIC_URL`, one or more realms, role rules, and usually the login code off. |
| A deploy that sets everything up at launch (container, Kubernetes) | [Sign-in from the environment](#sign-in-from-the-environment): the realms as `HOPPER_SIGN_IN_*` variables, secrets as mounted files. |

## Managing sign-in in Settings

Sign-in is not a file. Everything about it — the realms, their settings, the login code and no
sign-in — is kept in the daemon's database and changed in **Settings → Sign-in**,
by an admin. Every setting is a field of a form; nothing is written as YAML or JSON.

The page is laid out the way sign-in works (issue #256), in five parts. Every switch says **On** or
**Off** in words beside it.

1. **GitHub**: people sign in with GitHub through the hopper's app ([GitHub](#github)), and signing in
   also connects the GitHub their jobs work through. The page names the admin — the user the first
   person to sign in with GitHub signs in as — or, before anyone has, says the first who does becomes
   admin. The GitHub realm's row has its switch, and says who else gets in by its role rules and what
   anyone else gets. A new hopper starts with this realm; there is [no bootstrap login](#no-bootstrap-login):
   a new hopper holds no user until someone signs in. Removed, the part offers **Add GitHub sign-in**.
2. **Other ways to sign in**: optional — a directory (LDAP or Active Directory), an identity provider
   (OpenID Connect or SAML), or an auth gateway in front of the hopper. Each row has its type, its
   switch, who gets in, and — for OIDC and SAML — the callback URL (and SAML metadata URL) to register
   with the identity provider, ready to copy. The part says that whoever signs in one of these ways
   still connects their GitHub in **Sources** for their jobs ([GitHub](#github)); it names no username
   and password form, since the hopper keeps no passwords of its own. None: GitHub is the only way to sign in.
3. **Sessions**: how long a session lasts — the idle timeout and the longest a session may last, in
   hours, saved together ([Sessions and logout](#sessions-and-logout)).
4. **Device links**: the login code on or off. On, someone signed in can open the hopper on another
   device by a one-time link or QR code, and an admin can give a new user a link that signs them in.
   Off, neither works.
5. **No sign-in**: off, or the role anyone who reaches the hopper gets ([No sign-in](#no-sign-in)).

- **Add realm** (in Other ways to sign in): pick a type, fill in its fields (every one: [Realm settings](#realm-settings)) and
  **Save**. A field left empty takes its default, shown greyed in the field.
- **Edit** (pencil): the same form, filled in — for GitHub, its label and role rules. The name stays: sign-ins are linked to users by it,
  and the identity provider holds it in the callback URL. To rename, remove the realm and add a new one.
- **Move up / down**: the order among the other ways. The username and password form tries the LDAP realms that are on in
  this order, and the first that accepts the password signs in. The OIDC and
  SAML realms that are on are sign-in buttons, in this order, after GitHub's.
- **On / off**: a realm that is off signs nobody in, and the sessions it made end at once. Its secret
  need not be set while it is off.

A change **works at once**, without a restart: the sign-in page follows it, and sessions follow it as
they would at a restart (a realm off or removed, or an account no rule lets in any more, loses its
sessions; a changed role applies). A change that would not load is refused with the reason, naming
the field (a missing secret is named too) — nothing is saved. A change that would end **your
own** admin session (turning off or removing the realm you signed in with, lowering your own role,
turning off the login code you signed in with) is refused: sign in as an admin another way first.
Invalid sign-in config stop the daemon at start, with a message naming the field (`journalctl
--user -u hopper`): sign-in fails closed, never open.

**Locked out.** If nobody can sign in as admin any more, give yourself admin with a role rule in
[the sign-in config from the CLI](#the-sign-in-config-from-the-cli) where the hopper runs, and restart it.

**Secrets are typed into the realm's form** (**Client secret**, **Bind password**) and stored with the
realm in the database, like every other setting. They are never shown again: the field says whether
one is set, a save with the field left empty keeps it, and the cross beside it removes it (an OIDC
realm without one is a public client). Nothing to set where the daemon runs, and no restart. The SAML
certificate is not a secret: it is pasted into its field (PEM or bare base64). A realm can also be
set up, secret and all, from the daemon's environment: [Sign-in from the environment](#sign-in-from-the-environment).

## Realm settings

Every type has a **Name** (lowercase letters, digits, dashes; part of the callback URL), a **Label**
(shown in Settings and on the sign-in button; default: the name), and is on or off. Every type has **role rules** and a **default role** ([UI roles and role rules](#ui-roles-and-role-rules)).
The setting's name in error messages is in brackets.

| type | field | default | |
|---|---|---|---|
| `ldap` | Directory URL (`url`) | — | `ldaps://host[:port]`, or `ldap://` with StartTLS on; plain `ldap://` only to `127.0.0.1`/`localhost`. |
| | StartTLS (`startTls`) | off | Upgrade an `ldap://` connection with StartTLS. |
| | Bind DN, Bind password (`bindDn`, `bindPassword`) | none (anonymous search) | The account that searches for the user, and its password (a secret: stored, never shown). |
| | User base (`userBase`) | — | Where people are: `ou=people,dc=example,dc=com`. |
| | User filter (`userFilter`) | `(uid={username})` | `{username}` is the typed username, escaped. Active Directory: `(sAMAccountName={username})`. |
| | Subject attribute (`attributes.subject`) | the entry's DN | A stable id: `entryUUID` (OpenLDAP), `objectGUID` (AD). |
| | Username / Email / Name / Group attribute (`attributes.…`) | `uid` / `mail` / `cn` / `memberOf` | Attribute names. Group values are group DNs. |
| | Group search base, filter, name attribute (`groupSearch.…`) | none; `(member={dn})`; `cn` | Groups found by search, for a directory without `memberOf`; the group is known by its name attribute. |
| `oidc` | Issuer URL (`issuer`) | — | Discovery reads `<issuer>/.well-known/openid-configuration`. https (http only to `127.0.0.1`/`localhost`). |
| | Client ID (`clientId`) | — | |
| | Client secret (`clientSecret`) | none | A secret: stored, never shown. None for a public client (PKCE only). |
| | Scopes (`scopes`) | `openid email profile` | Space-separated. Add what your groups claim needs (`groups` at Okta). |
| | Email / Username / Name / Groups claim (`claims.…`) | `email` / `preferred_username` / `name` / `groups` | Claim names, read from the ID token, then userinfo. Groups may be a list or one string. |
| | Trust unverified email (`trustUnverifiedEmail`) | off | Count the email even without `email_verified: true`. Only for an issuer whose emails you control. |
| | Machine token audience (`tokenExchange.audience`) | off | Set: at each sign-in the hopper asks for `offline_access`, keeps the person's refresh token sealed in their user's vault, and exchanges it at the issuer (RFC 8693 token exchange) for a token for this audience on each of their terminal calls to a client target. A machine that trusts this issuer (`HOPPER_CLIENT_ACTING_PERSON_ISSUERS`, with the same audience) checks it. The issuer must allow the token exchange for this client. Issue #3149 part 7. |
| | Machine token type (`tokenExchange.requestedTokenType`) | `urn:ietf:params:oauth:token-type:access_token` | The token type the exchange asks for. The machine needs a JWT: use `urn:ietf:params:oauth:token-type:jwt` for an issuer whose access tokens are not JWTs. |
| `github` | Role rules only | — | It signs in through the hopper's app (its public client id, no secret): nothing of an app is set on the realm. Another app or GitHub Enterprise: `HOPPER_GITHUB_URL`, `HOPPER_GITHUB_CLIENT_ID`, `HOPPER_GITHUB_APP_SLUG` in the daemon's environment. |
| `saml` | Sign-on URL (`entryPoint`) | — | The IdP's single sign-on URL (HTTP-Redirect binding). |
| | Identity provider certificate (`idpCert`) | — | The IdP's signing certificate: PEM or bare base64. |
| | Identity provider issuer (`idpIssuer`) | none | The IdP's entity id. Set it: a response from another issuer is then refused. |
| | Entity ID (`entityId`) | `<sign-in origin>/ui/auth/<name>/metadata` | This service's entity id (the IdP calls it Identifier or Audience). |
| | Email / Name / Groups / Username attribute (`attributes.…`) | `email` / `displayName` / `groups` / NameID | Attribute names in the assertion. |
| | Require a signed response (`requireSignedResponse`) | off | Also require the whole response signed. The assertion must be signed either way. |
| `gateway` | Issuer URL (`issuer`) | — | The issuer of the tokens the gateway forwards. Discovery reads `<issuer>/.well-known/openid-configuration` for its keys or its introspection endpoint. https (http only to `127.0.0.1`/`localhost`). |
| | Check (`check`) | `jwt` | `jwt`: verify the token's signature against the issuer's keys, and its issuer, audience and times. `introspection`: ask the issuer whether the token is active (RFC 7662), for opaque tokens. |
| | Audience (`audience`) | — | Space-separated. A token must name one of them in `aud`. Required for `jwt`; for `introspection`, checked when set. |
| | Token header (`header`) | `authorization` | The request header the gateway forwards the token in. `authorization` carries `Bearer <token>`; any other header carries the token alone (`x-forwarded-access-token` for oauth2-proxy). |
| | Client ID, Client secret (`clientId`, `clientSecret`) | none | `introspection` only, and then both required (the secret once the realm is on): the hopper's client at the issuer, sent with HTTP Basic. The secret is stored, never shown. |
| | Email / Username / Name / Groups claim (`claims.…`) | `email` / `preferred_username` / `name` / `groups` | Claim names, read from the token or the introspection answer. A token without the username claim takes the `username` claim, else the local part of the email the realm counts ([The username of a gateway identity](#the-username-of-a-gateway-identity)). |
| | Trust unverified email (`trustUnverifiedEmail`) | off | Count the email even without `email_verified: true`. |
| | First sign-in becomes admin (`firstAdmin`) | off | While no admin exists, the first person this realm accepts becomes admin ([The first gateway admin](#the-first-gateway-admin)). |
| | Role provider (`roles.provider`) | the role rules | `check`: an authorization service decides the role ([Roles from an authorization service](#roles-from-an-authorization-service)). |
| | Role check URL, Role check object (`roles.check.url`, `roles.check.object`) | — | With `roles.provider: check`, both required: where the hopper asks, and the resource that stands for this hopper there. https (http only to `127.0.0.1`/`localhost`). |
| | Admin / Operator / Viewer permission (`roles.check.permissions.…`) | `can_admin` / `can_operate` / `can_view` | The permission on the object that grants each role. |

### How an OIDC sign-in is checked

The hopper checks the ID token of each OIDC sign-in (openid-client) before it reads a claim (issue #1380):

- **The signature**, against the keys the issuer publishes at the `jwks_uri` of its discovery document.
  A token signed with a shared secret (`HS256`) has no published key: it is refused. Set the client to
  sign ID tokens with `RS256` or `ES256` at the identity provider.
- **`iss`** must be the issuer, **`aud`** must name the client ID, **`exp`** must not have passed, and
  **`nonce`** must be the one this sign-in sent.
- **`email`** counts only with `email_verified: true` (or **Trust unverified email**).

**Key rotation needs no person.** The hopper keeps the issuer's keys for at most five minutes. A token
signed with a key id it does not know makes it read the keys again, at most once a minute. A key the
issuer removed stops working when the hopper reads the keys again: five minutes after the last read at
the latest. An identity provider that publishes a new key before it signs with it (Google, Entra ID,
Okta, Auth0, Keycloak all do) is picked up at its first sign-in.

## Sign-in from the environment

Realms, the login code and no sign-in can be set up at launch by the daemon's environment, the way
Grafana takes its settings: for a container or Kubernetes deploy that is set up from its manifests,
with no config file and no persistent volume. The variables are read at **every start** and written to
the database, so the environment wins: a realm it sets up replaces the stored realm of the same name,
in its place (or is added at the end), and a change made to it in Settings lasts until the next start
(Settings marks it *set from the environment*). Realms the environment does not name are left as they
are. Remove the variables and the realm stays as last set.

| variable | |
|---|---|
| `HOPPER_SIGN_IN_REALM_<NAME>_TYPE` | Sets up the realm `<name>`: `ldap`, `oidc`, `github`, `saml` or `gateway`. The name is `<NAME>` in lowercase, `_` as `-`: `HOPPER_SIGN_IN_REALM_COMPANY_SSO_TYPE` is the realm `company-sso`. |
| `HOPPER_SIGN_IN_REALM_<NAME>_<SETTING>` | One setting of it: the setting's name in [Realm settings](#realm-settings) in upper snake case — `LABEL`, `ENABLED`, `ISSUER`, `CLIENT_ID`, `CLIENT_SECRET`, `SCOPES`, `CLAIMS_GROUPS`, `BIND_DN`, `BIND_PASSWORD`, `ATTRIBUTES_SUBJECT`, `GROUP_SEARCH_BASE`, `IDP_CERT`, `AUDIENCE`, … Role rules: `ROLES_<ROLE>_<MATCH>` (`ROLES_ADMIN_GROUPS`, `ROLES_OPERATOR_EMAIL_DOMAINS`) and `ROLES_DEFAULT_ROLE`. |
| `HOPPER_SIGN_IN_LOCAL_ENABLED` | The login code: `true` or `false`. |
| `HOPPER_SIGN_IN_NONE_ROLE` | No sign-in: `viewer`, `operator`, `admin`, or `off`. |

Values: a switch is `true` or `false`; scopes and audiences are separated by spaces or commas; a role
rule's values by commas, or a JSON array when a value holds a comma (an LDAP group DN). **Every one can
come from a file**: `<variable>_FILE` names it (a mounted secret; one trailing newline dropped) — the way
to hand in a client secret or a certificate. A variable the hopper cannot use — an unknown setting, a
value the realm refuses, a realm without its `_TYPE` — stops the daemon at start, naming the variable;
nothing is written.

Step by step for each way in — an auth gateway, OIDC, SAML, a directory, GitHub — with where the
variables go in each deploy and how to check it worked: `docs/deploy.md` "Sign-in set up at launch".

An OIDC realm in a compose file or a Kubernetes manifest:

```sh
HOPPER_SIGN_IN_REALM_CORP_TYPE=oidc
HOPPER_SIGN_IN_REALM_CORP_LABEL=Corp SSO
HOPPER_SIGN_IN_REALM_CORP_ISSUER=https://idp.example.com/realms/corp
HOPPER_SIGN_IN_REALM_CORP_CLIENT_ID=hopper
HOPPER_SIGN_IN_REALM_CORP_CLIENT_SECRET_FILE=/run/secrets/corp_client_secret
HOPPER_SIGN_IN_REALM_CORP_ROLES_ADMIN_GROUPS=hopper-admins
HOPPER_SIGN_IN_REALM_CORP_ROLES_DEFAULT_ROLE=viewer
HOPPER_SIGN_IN_LOCAL_ENABLED=false
```

## The sign-in config from the CLI

For scripts, and to mend sign-in that locks everyone out, the operator CLI reads and replaces the
**sign-in config** — the realms with their settings, the login code and no sign-in, the config record
`sign-in`, as one JSON value — on the daemon's host. `hopper config get sign-in` prints it,
`hopper config version sign-in` prints its version, and `hopper config set sign-in --if-version
<version>` replaces it with the JSON on stdin. A record that does not load, or that changed since you
read its version, is refused and nothing is written. A change made with the CLI applies at the next
start (`systemctl --user restart hopper` on the host install).

After a lockout, give yourself admin with a role rule in a realm you can sign in with — your GitHub user
id (`id` in `https://api.github.com/users/<login>`) in the GitHub realm's `roles.admin.subjects`:

```sh
hopper config get sign-in > sign-in.json      # add your id to the GitHub realm's "roles": { "admin": { "subjects": [...] } }
hopper config version sign-in
hopper config set sign-in --if-version <version> < sign-in.json
systemctl --user restart hopper
```

For a realm set from the environment, set `HOPPER_SIGN_IN_REALM_<NAME>_ROLES_ADMIN_SUBJECTS` instead and
restart: the environment wins.

The record holds the realms' secrets as stored: whoever runs the CLI holds the database's credentials,
which open them anyway. In the record each field has the name in brackets in [Realm settings](#realm-settings); `version` is
`1`, `local.enabled` the login code (default on), `none.role` no sign-in (absent: off), `githubAdmin`
the [first GitHub admin](#ui-roles-and-role-rules) (absent: nobody yet), `superAdmins` the
[super admins](#super-admins) (absent: the first GitHub admin), and `realms`
the realms in order, each with `name`, `label`, `type`, `enabled` (absent: on) and `roles`.

**From before.** Older installs were migrated when the daemon updated: the sign-in document of an
earlier version became realms (issue #185), then the JSON record (issue #198). A realm that named the variable holding its secret (`clientSecretEnv`, `bindPasswordEnv`) takes
the secret from that variable into the database at the first start after the update (issue #216);
after that the variable can go. Nothing to do; sign-ins and sessions carry on. **The password user
realm is gone** (issue #237): the update removes every password realm, its accounts, and the links
of their sign-ins to users; the users and their work stay. Sign in with a login code (the start logs
one while nothing else signs `admin` in) or another realm. A sign-in config left with no way in turns
the login code on. `HOPPER_SIGN_IN_ADMIN_PASSWORD` and a `password` realm type stop the daemon at
start, naming the variable.

## No sign-in

Settings → Sign-in → **Without a realm** → **No sign-in**: pick the role (viewer, operator or admin).

Anyone who reaches the UI gets a session with that role, without a credential: the UI takes it by
itself (`POST /ui/auth/none`; the exact UI origin is required, so another site cannot mint one in a
visitor's browser). The daemon logs `NO SIGN-IN is on` at every start. It combines with the rest:
no sign-in as viewer plus a realm or the login code means everyone may look and those who sign
in may act. Use it only where something in front — a VPN, a proxy with its own login, a network only
you reach — already decides who gets in. As admin, anyone who reaches the UI can change every setting.
No sign-in signs everyone in as one user — its own, made by its first visitor (`admin` on a hopper from
before, issue #238) — so it stays off while the hopper has more than one user, and no user is added
while it is on.

## No bootstrap login

There is no bootstrap login (issue #238). A new hopper creates no user, no account, no password and no
login code (`hopper login-code` and `open-ui.sh` are gone; the first sign-in by login code of issue #237
is gone too). The way in is a realm, or a [local account](#local-accounts) the operator adds:

- **Sign in with GitHub**, which every hopper offers ([GitHub](#github)). [The first person to sign in
  with GitHub](#ui-roles-and-role-rules) is the admin, so sign in before anyone else can reach the UI.
- **No GitHub and no identity provider**: add the first admin's [local account](#local-accounts) with
  `hopper local-account add`, then sign in with its email and password.
- **Each person gets a whole environment of their own**: the first sign-in of each identity makes its
  user ([Who signs in as which user](#who-signs-in-as-which-user)).
- **A hopper from before** keeps its default admin account `admin` and its work until the first person
  signs in with GitHub. Its start hands out no login code any more: sign in with GitHub (which makes a
  new user), and the next start folds `admin` into that user (issue #265): `admin` is gone, and
  everything it held — jobs, questions, history, machines, sources, settings, sign-ins — is yours
  ([Who signs in as which user](#who-signs-in-as-which-user)).
- **No way in** — no realm that is on, no sign-in off — is left as it is: the sign-in page says that
  sign-in with GitHub is not set up. Turn the GitHub realm back on from
  [the sign-in config from the CLI](#the-sign-in-config-from-the-cli) or the environment.

A login code still exists, minted only from a signed-in session: a device link (for the session's own
user) and a new user's login link. It is no admin login (issue #240): it signs in with role `admin`
inside its own user ([the instance admin](#the-instance-admin)).

**Rate limit.** Every sign-in route (`/ui/login`, `/ui/auth/…`) together accepts 20 attempts a
minute per client address; past that, 429 until the minute is over. Behind a reverse proxy every
client has the proxy's address, so the limit is shared: add a per-client limit at the proxy for a
public deploy.

## Local accounts

The hopper's own accounts (issue #1380): an email and a password, or a [passkey](#passkeys), for a hopper with no identity provider
and no GitHub, and for its first admin. They are no realm of the sign-in config: they sign in through the
reserved realm name `local-accounts`, and no realm may take that name. The username and password form
tries them first, while there is one, then each LDAP realm that is on.

- **The first admin.** On the daemon's host (or in its pod), with the database's credentials, add the
  account; the password comes on stdin, never as an argument:

  ```sh
  hopper local-account add admin@example.com --role admin < password-file
  ```

  Then sign in on the sign-in page with that email and password. The first person to sign in on a new
  hopper is its first user; an admin who signed in with a local account is [the instance admin](#the-instance-admin).
  `hopper local-account list | password <email> | remove <email>` list the accounts, set a password (on
  stdin) and remove an account. A running daemon takes a new account or password at the next sign-in;
  the sessions of an account the CLI removed or lowered follow at its next start.
- **Settings → Sign-in → Local accounts** (the instance admin): add an account (email, role, password),
  change its role, set its password, or remove it. Each account has its own role; no role rule applies to
  it. A password has 12 characters at least.
- **An admin runs the hopper, never another user's work.** Once an account has signed in, it signs in as
  its own user: an admin cannot set its password, nor add it again after it was removed (409). Its user
  changes the password in Settings → Sign-in → Your password, with the current one; the account's other
  sessions and API tokens end. Its grants stay (an agent's delegation): end one in Users & access → API tokens.
- **No lockout from the UI.** The account you signed in with cannot be removed, nor lowered from admin,
  from Settings: sign in as an admin another way first, or use the CLI.
- **What is kept.** A salted scrypt hash of each password (`local_accounts`), made by Node's crypto, never
  the password. An email is kept in lowercase and compared so. An unknown email costs the same time as a
  wrong password, and both answer "wrong email, username or password".

**Residual risk.** A password is only as strong as the person picks it, and the sign-in form answers
anyone who reaches the UI: 20 attempts a minute per client (see "Rate limit" above); add a limit at the
proxy for a public URL. A [passkey](#passkeys) signs in with no password at all.

### Passkeys

A local account can sign in with a passkey in place of its password (issue #1380): a WebAuthn credential on the
person's device, checked by `@simplewebauthn/server`. The device must prove the person (a PIN or a biometric).

- **Add one.** Sign in with the account, then open **Settings → Sign-in → Your passkeys** and select **Add passkey**.
  Give it a name. The list shows each passkey's name, host name, when it was added and when it was last used.
- **Sign in with it.** The sign-in page shows **Sign in with a passkey** under the password form, while some account
  has one. It asks for no email: the passkey names its account.
- **One host name each.** A passkey signs in only at the host name it was added at. A passkey added at `localhost` does
  not sign in at the public URL: add one there too.
- **The password stays.** A password change removes no passkey. Only the account's own session adds or removes its
  passkeys; an admin who removes the account removes its passkeys too. Settings → Sign-in → Local accounts shows each
  account's passkey count.
- **What is kept.** The public key, the credential id, the host name, the signature counter and when it was used. No
  secret.

## The source email match

A GitHub account that a person connects from Sources must have, among its verified emails, the email they
signed in with (issue #1380). This setting is on by default.

- **At the connect.** The hopper reads the account's verified emails from GitHub after the device code is
  approved. When none of them is the email of the person's sign-in, the hopper keeps nothing, deletes the new
  grant at GitHub when it can, and Sources shows why. When GitHub does not show the account's emails, the
  hopper cannot check them, and it refuses the account too.
- **At each renewal.** The account keeps the email it was connected for. Each renewal of its token reads
  the verified emails again. An account that lost the email stops: Sources asks to connect it again, and its
  source pauses. The person stays signed in. GitHub not answering this read stops nothing.
- **What it does not check.** A sign-in with GitHub itself (the account is the person's identity), a held
  sign-in taken from Sources, and a sign-in that gave no email (no sign-in, a login code). An account
  connected before this setting existed is not checked until it is connected again.
- **Turn it off** in Settings → Sign-in → Source email match (the instance admin), or with
  `POST /ui/api/source-email-match` `{ "on": false }`. It applies at once, to the next connect and the
  next renewal. Each change is recorded (`source_email_match.changed`).

## GitHub with a personal access token

A person can connect GitHub in Sources with a personal access token of their own account (issue #1380). The
hopper's GitHub App is not needed for it.

1. Make a token at https://github.com/settings/tokens. A fine-grained token needs read and write access to
   issues, pull requests and contents in the repositories your jobs use, and read access to email addresses.
   A classic token needs the `repo` and `user:email` scopes.
2. In Sources → GitHub account, paste the token in **Personal access token** and click **Connect with a
   token**.
3. Choose the job repositories from **Repositories the token reaches**.

- **Checks.** GitHub must take the token. The source email match applies as for a device code.
- **Where it is kept.** In your vault, sealed under the master key, as every connection's token. The hopper
  never shows it again, and never deletes it at GitHub: delete it at GitHub yourself when you stop using it.
- **When it ends.** Nothing renews a token. When GitHub refuses it (it expired, or you deleted it), the
  source pauses and Sources asks to connect again. You stay signed in.

## A second GitHub account

A person can work from more than one GitHub account, for example a work account beside a personal one (issue
#1448). Connect the first account as above. Then add each other account with a personal access token of that account.

1. Make a token of the other account at https://github.com/settings/tokens, with the same access as above.
2. In Sources → GitHub account, under **Add another GitHub account**, paste the token and click **Add with a token**.
3. In the new panel, **GitHub account 2**, choose its job repositories.

- **One account per repository.** A repository is a job repository of one account only. A job of that repository
  acts as that account, for its GitHub requests and its git, and the job page names it in **GitHub as**.
- **Intake.** Each account has its own job source, `github-account-2` and so on. The hopper adds it. It is not in the
  plugins config.
- **Checks.** GitHub must take the token, and the source email match applies. An account connected already is refused.
- **When it ends.** Only that account pauses. Its panel asks for a new token. The other accounts go on.
- **Remove this account** forgets the account, its token and its job repositories. Delete the token at GitHub yourself.

## A GitLab account

A person can also attach a GitLab account, at https://gitlab.com or at a GitLab of their own (issue #1448, parts 2 and 3).
The hopper lists the issues labelled `hopper` in the projects picked for it in Intake. An issue of a trusted origin, assigned
to the account, becomes a job: it fetches and pushes through the hopper with the account's token, and opens a merge request
(design.md "Jobs through GitLab").

1. Make a personal access token at GitLab (on gitlab.com: https://gitlab.com/-/user_settings/personal_access_tokens), with
   the scopes `api` (the hopper's labels on an issue), `read_user` (the source email match) and `write_repository` (a
   job's git fetch and push).
2. In Sources → GitLab, give the GitLab URL (`https://gitlab.com` when it is not your own), paste the token and click
   **Connect GitLab**.
3. Pick the projects whose issues Intake lists, and click **Save**.

- **Checks.** GitLab must take the token, and the source email match applies: one confirmed email of the GitLab account
  must be the email you signed in with. A token that may not read the account's emails is refused while the match is on.
- **The token** is kept in your vault as a system secret, sealed under the master key. No route answers it.
- **The URL** is https, or http only on this machine (`localhost`, `127.0.0.1`).
- **When it ends.** When GitLab refuses the token, only the GitLab account pauses. Its panel says **reconnect needed** and
  asks for a new token. The GitHub accounts go on.
- **Remove this account** forgets the account and its token. Revoke the token at GitLab yourself.

## LDAP realm

People sign in on the same username and password form with their directory account. The hopper
binds as a search account (or anonymously), finds the one entry `userFilter` names under `userBase`,
then binds as that entry with the password typed: the directory checks the password, the hopper
never sees a hash.

OpenLDAP or FreeIPA:

| field | value |
|---|---|
| Type | LDAP or Active Directory |
| Name | `directory` |
| Label | Directory |
| Directory URL | `ldaps://ldap.example.com` |
| Bind DN | `cn=hopper,ou=services,dc=example,dc=com` |
| Bind password | the search account's password |
| User base | `ou=people,dc=example,dc=com` |
| Subject attribute | `entryUUID` |
| Role rules | admin for these groups: `cn=hopper-admins,ou=groups,dc=example,dc=com`; operator for these groups: `cn=hopper-operators,ou=groups,dc=example,dc=com` |

Active Directory:

| field | value |
|---|---|
| Type | LDAP or Active Directory |
| Name | `ad` |
| Label | Company account |
| Directory URL | `ldaps://dc1.corp.example.com` |
| Bind DN | `CN=hopper,OU=Service Accounts,DC=corp,DC=example,DC=com` |
| Bind password | the search account's password |
| User base | `DC=corp,DC=example,DC=com` |
| User filter | `(sAMAccountName={username})` |
| Subject attribute | `objectGUID` |
| Username attribute | `sAMAccountName` |
| Name attribute | `displayName` |
| Role rules | admin for these groups: `CN=Hopper Admins,OU=Groups,DC=corp,DC=example,DC=com` |


- **Groups** are the values of the **Group attribute** (default `memberOf`): full group DNs, compared
  exactly as the directory gives them. A directory without `memberOf` (an OpenLDAP without the
  memberof overlay): set **Group search base** to `ou=groups,dc=example,dc=com` and match on the
  group's `cn` (a rule for the group `hopper-admins`).
- **Subject**: set **Subject attribute** to an id that survives a rename (`entryUUID`, `objectGUID`).
  Left out, it is the entry's DN, which changes when the person is moved or renamed — and then signs
  in as a new user.
- The **email** (`mail`) counts as verified: the directory vouches for it, so `emails` and
  `emailDomains` rules apply.
- **TLS**: `ldaps://`, or `ldap://` with **StartTLS** on; the server's certificate must be trusted by
  Node (a private CA: `NODE_EXTRA_CA_CERTS=/path/ca.pem` in the daemon's environment).
- With two LDAP realms on, the form tries them in their order; the first that
  accepts the password signs in. When none accepts and a directory could not be reached, the answer
  is "sign-in could not be checked", naming the realm — not "wrong password".

## Behind an auth gateway

When an auth gateway in front of the hopper already signs people in — Envoy Gateway with its OIDC
filter, oauth2-proxy, an ingress with OIDC plugged in — the hopper does not sign anyone in itself. The
gateway gets the token from the identity provider and forwards it on every request; a **gateway realm**
checks that token and turns it into a UI session. Nobody sees a sign-in form: the UI takes the session
by itself when it opens.

The token is checked one of two ways, each through an established library:

- **`jwt`** (the default): the signature against the issuer's published keys (JWKS), and the token's
  issuer, audience (`aud`), expiry and not-before, with 30 seconds of clock difference allowed (`jose`).
- **`introspection`**: the issuer's introspection endpoint answers whether the token is active, as the
  hopper's own client (RFC 7662, `openid-client`). For opaque access tokens.

Envoy Gateway with OIDC, its access token in `Authorization`:

```yaml
apiVersion: gateway.envoyproxy.io/v1alpha1
kind: SecurityPolicy
metadata: { name: hopper-oidc }
spec:
  targetRefs: [{ group: gateway.networking.k8s.io, kind: HTTPRoute, name: hopper }]
  oidc:
    provider: { issuer: https://idp.example.com/realms/corp }
    clientID: hopper-gateway
    clientSecret: { name: hopper-gateway-secret }
    redirectURL: https://hopper.example.com/oauth2/callback
    forwardAccessToken: true
    refreshToken: true              # renew the access token, so the hopper session renews too
    defaultRefreshTokenTTL: 720h    # used only when the refresh token names no expiry
    cookieConfig: { sameSite: Lax }
```

and in Settings → Sign-in (or the sign-in config), the realm:

| field | value |
|---|---|
| Type | Auth gateway in front of the hopper |
| Name | `gateway` |
| Issuer URL | `https://idp.example.com/realms/corp` |
| Audience | the `aud` the identity provider puts in access tokens for this gateway (Keycloak: add an audience mapper naming `hopper`) |
| Role rules | admin for these groups: `hopper-admins`; default role `viewer` |

Then turn the login code off, and remove or turn off the other realms, so the gateway is the only way
in. `HOPPER_PUBLIC_URL` is the address people reach through the gateway.

- **Reach the hopper only through the gateway.** The token is the credential: anyone who holds a valid
  token for the audience and reaches the hopper's port directly signs in too. Keep the port on
  loopback or a network only the gateway reaches (`HOPPER_LAN_PEERS` naming the gateway's address).
- **The audience matters.** Without it, any token the issuer gave any client would do; `jwt` refuses
  to start without one.
- **Several gateway realms** are tried in order; the first that accepts the token signs in. A token
  refused by all of them is 403 with the reasons; an issuer that could not be reached is 502, naming
  the realm.
- **The gateway stays the authority.** The session is the hopper's own, as for every realm, but it renews
  only while the token the gateway forwards still checks out for the same person: at most once a minute,
  on a request of the session's, the hopper checks that token again. Refused (expired, revoked, no token,
  another person's), the session ends (`refresh-refused`), unless another request of the session was checked
  well meanwhile. The page then takes a new session from the gateway's token in place: the view stays, and the
  refused call is sent again. It loads again only when the gateway must ask the person to sign in. An issuer that cannot be reached does not end it at once: it ends only 5 minutes after the last good check
  (`provider-unreachable`), and until then it is not renewed. Logging out of the hopper ends the hopper
  session only; with the gateway still signed in, the next visit takes a new one.
- **The gateway's own settings decide how long people stay signed in at the gateway.** The token it
  forwards lives as long as the identity provider's access token; the gateway keeps it fresh only if it
  refreshes it. For Envoy Gateway, in the `SecurityPolicy`'s `oidc`:

  | field | what it does |
  |---|---|
  | `refreshToken` | `true` (Envoy's default): when the access and ID tokens expire, Envoy gets new ones with the refresh token. `false`: the person goes back through the identity provider each time the access token expires, and the hopper session ends with it. |
  | `defaultTokenTTL` | The access and ID tokens' lifetime when the identity provider's answer gives none. With an answer that does, Envoy uses that. |
  | `defaultRefreshTokenTTL` | The refresh token's lifetime when it carries no `exp` or is not a JWT. Default `604800s` (one week): past it the person signs in at the identity provider again. |
  | `cookieDomain` | The domain of the access and ID token cookies; unset, the request's host (no subdomains). |
  | `cookieNames` | Names of those cookies (`accessToken`, `idToken`), when two gateways share a domain. |
  | `cookieConfig.sameSite` | The cookies' SameSite attribute (`Lax`, `Strict`, `None`); unset by default. |
  | `forwardAccessToken` | Must be `true`: it is the token the hopper checks. |

  The identity provider's own settings bound all of these: its access token lifetime, its refresh token
  (or SSO session) idle and maximum lifetimes, and whether it rotates refresh tokens. Set the hopper's
  [session lengths](#sessions-and-logout) no longer than the gateway's refresh token lifetime, or the
  hopper session outlives the gateway's and ends at the next check.
- The gateway realm composes with the others: with an LDAP realm also on, the sign-in page shows
  both, and **Sign in through the gateway** tries the token again.
- **A refusal says what the hopper saw** (issue #2996). When the realm accepts the token but no rule (or
  the authorization service) grants a role, the refusal names the values the role rules match on — the
  subject, the username and the claim it came from, the email and the groups —, in the journal line and
  on the sign-in page:

  ```
  signed in at the gateway, but the sign-in config grants this account no role (Gateway: subject "8c1f…", username "ada" (from username), email none, groups "devs")
  ```

  Write the rule from it: a `subjects` rule with that subject is the surest. An email shows only when the
  realm counts it (`email_verified: true`, or `trustUnverifiedEmail`). An authorization service that
  could not be asked says `authorization service unavailable` instead.

### The username of a gateway identity

An identity provider often leaves profile claims such as `preferred_username` out of its access tokens,
and the gateway forwards only the access token. When the token has no username claim (`claims.username`,
default `preferred_username`), the hopper takes, in order:

1. the `username` claim;
2. the local part of the email, when the realm counts the email (`ada` of `ada@example.com`).

The refusal above says which one it used. A `usernames` rule matched on the local part of an email is
only as safe as the domains the issuer gives emails for: prefer `subjects`, groups or `emails` rules.

### The first gateway admin

A hopper only a gateway signs in to has no first GitHub admin, and with the login code off nobody can
get admin from the UI. Turn **First sign-in becomes admin** (`firstAdmin: true`) on for one gateway
realm, before anyone reaches the hopper (issue #2996):

- The first identity that realm accepts **while no admin exists** becomes admin, whatever the role rules
  or the authorization service say. No admin exists while there is no super admin (nor a first GitHub
  admin), no local account with role `admin`, and no session with role `admin` (a login code's included).
- The hopper records it once, as the first of the `superAdmins` in [the sign-in config](#the-sign-in-config-from-the-cli),
  so it holds across restarts and realms set from the environment (`HOPPER_SIGN_IN_REALM_<NAME>_FIRST_ADMIN=true`).
  The journal says so: `<realm> made <realm> <subject> admin: the first sign-in while no admin exists`.
- After that the setting makes nobody admin; everyone else gets what the rules grant. Turn it off again
  when the admin is in.
- Off by default. Whoever the gateway lets through first gets admin, so keep the hopper unreachable to
  others until you have signed in.

### Roles from an authorization service

In a shared deployment, a platform can keep who may administer, operate or view each app in an
authorization service, and the app asks it. A gateway realm can take its roles from there in place of
its role rules (issue #2986): set `roles.provider` to `check`.

```sh
HOPPER_SIGN_IN_REALM_EDGE_ROLES_PROVIDER=check
HOPPER_SIGN_IN_REALM_EDGE_ROLES_CHECK_URL=https://authz.example.com/check
HOPPER_SIGN_IN_REALM_EDGE_ROLES_CHECK_OBJECT=app:hopper
# Optional; these are the defaults:
HOPPER_SIGN_IN_REALM_EDGE_ROLES_CHECK_PERMISSIONS_ADMIN=can_admin
HOPPER_SIGN_IN_REALM_EDGE_ROLES_CHECK_PERMISSIONS_OPERATOR=can_operate
HOPPER_SIGN_IN_REALM_EDGE_ROLES_CHECK_PERMISSIONS_VIEWER=can_view
```

Or in Settings → Sign-in, in the realm's form: Role provider, Role check URL, Role check object and the
three permissions.

- **The request.** At each gateway sign-in and each [renewal](#behind-an-auth-gateway), once the realm
  accepted the token, the hopper asks once for each permission, at the same time:
  `POST <url>` with `Authorization: Bearer <token>` — the person's own token, as the gateway forwarded
  it — and the body `{ "object": "<object>", "permission": "<permission>" }`. The service answers
  `200` with `{ "allowed": true }` or `{ "allowed": false }`.
- **The highest permission allowed decides the role.** None allowed → no role, no session ("signed in at
  the gateway, but the authorization service grants this account no role").
- **It fails closed.** No answer within 10 seconds, another status, or another body is an error, never a
  no: the sign-in is 502 "authorization service unavailable (<realm>): …", and no session starts. At a
  renewal, an error is treated as an issuer out of reach: the session keeps its role, unrenewed, and ends
  5 minutes after the last good check (`provider-unreachable`).
- **A short cache.** An answer is kept for 60 seconds per subject; an error is not kept. A renewal takes
  the role the service answers now, so a change at the service reaches a session within about two minutes.
- **The role rules give only break-glass admin.** With a role provider, a subject in `roles.admin.subjects`
  and a [super admin](#super-admins) are admin without a check, also while the service is down. The other
  rules and the default role do nothing.
- **Settings → Sign-in → Admins** shows for each person where the role comes from: "from the
  authorization service" or "from the role rules". After a restart the hopper knows no answer until the
  person's next sign-in or renewal: until then the list says "role not known yet", and the sessions and
  [grants](#api-tokens) there are keep the role they have.

## Reading the API with a token

A script, a CLI or another service reads `/api/` with the same sign-in a person uses in the browser:
the token goes in `Authorization: Bearer <token>`, and the request reads as the user that sign-in
lands in — that user's work, with that user's role.

```sh
# The GitHub account you sign in with (any token GitHub grants it: here the gh CLI's)
curl -H "Authorization: Bearer $(gh auth token)" https://hopper.example.com/api/jobs
# Behind an auth gateway: the JWT it forwards, checked against the issuer's keys
curl -H "Authorization: Bearer $ACCESS_TOKEN" https://hopper.example.com/api/queue
```

- **Sign in through the UI first.** The token reads only as a user its identity already signed in as;
  it makes no new user. A GitHub token reads only as the user whose connected GitHub account it is:
  once it is forgotten (Sources → **Stop working through GitHub**, offered to a user signed in another
  way) it no longer does.
- **Reads only.** This door only reads. To change anything, use an API token ("API tokens", below).
- The same realms and role rules decide: turning the realm off, or a rule that grants no role, closes
  this door as it closes the sign-in page. A refused token is 401 with the reason, no role is 403, an
  issuer or GitHub that could not be asked is 502.
- A GitHub token revoked at GitHub may still read for up to a minute.

### API tokens

An API token (`Authorization: Bearer hopper_at_…`) reads `GET /api/*` and changes through `POST /ui/api/*`, as a UI
session does. How to make, use and revoke one, step by step: help page "API tokens and grants" (`/help/api-tokens`).
What sign-in decides about it:

- **Mint.** A person mints a **grant** from a UI session: Users & access → API tokens, `POST /ui/api/api-tokens`, or
  `hopper token mint`. The grant gives a refresh token (`hopper_rt_…`) and an API token. The agent trades the refresh
  token at `POST /ui/auth/token/refresh` for a new pair before the API token ends. An API token never mints a grant.
- **Exchange.** An agent with no UI session sends a sign-in this door accepts (a connected account's GitHub token, or
  a gateway's JWT) to `POST /ui/auth/api-token`, and gets one API token with no refresh token. It makes no new user,
  and it never gives a box token (`"box": true` is 400).
- **Role cap.** A token's role is never higher than its minter's. A grant follows its minter's sign-in: a lower role
  lowers the grant, and no role ends it. An exchanged token's role is at most the one the role rules give that
  sign-in. A token lives the admin's API-token lifetime at most (5–15 minutes).
- **Scopes.** A grant's token uses only the routes its scopes name (deny by default, 403). A box action also needs a
  box grant, which only a person mints.
- **OpenFGA decides each use** (`api_token#can_view|can_operate|can_administer`). Without OpenFGA, no grant is minted
  and no token is used: 503.

## UI roles and role rules

| UI role | may |
|---|---|
| `viewer` | read everything the UI shows |
| `operator` | + cancel and approve jobs; answer, close, dismiss questions and mark them seen; decide proposals and research reports; approve request cards; Merge now and Close PR (`hopper pr merge\|close`); share, revise and remove artifacts and revoke a share; submit and promote direct jobs; approve a low-risk infra plan; Report a bug |
| `admin` | + change their own user's configuration: plugins, machines, routing rules, webhooks, the rules, the queue gate; hand out device links; as [the instance admin](#the-instance-admin), also sign-in realms, users, updates, the plugin store, making others admin |

Each route's least role is in the API reference (`/docs/`).

A **super admin** is an admin who may also make others super admin or hand that over ([Super admins](#super-admins)).

What is the instance's — sign-in realms, users, updates, the plugin store, the totals across users —
is [the instance admin](#the-instance-admin)'s alone, not every `admin`'s.

A login code signs in with role `admin`, to the user it was minted for ([the instance admin](#the-instance-admin)). For every realm, its **role rules** decide, the same way for every type:

- A rule grants a role — `admin`, `operator` or `viewer` — to the subjects, usernames, emails, email
  domains or groups it lists, one per line. Any one match grants the role; **the highest matching
  role wins**.
- `emails`, `emailDomains`, `usernames` ignore case; `subjects` and `groups` compare exactly.
- Prefer identifiers the user cannot change: `subjects`, groups, verified emails. `usernames` is only
  as stable as the realm makes it — a GitHub login can be renamed and taken by someone else; an
  OIDC `preferred_username` is user-editable at some issuers.
  The email domain `example.com` matches `a@example.com`, not `a@sub.example.com`.
- Nothing matches → the **default role**; none → **no session** ("signed in, but the sign-in config
  grants this account no role"). A realm with no rules and no default role lets nobody in — on purpose.
- Only an email the realm vouches for counts: OIDC `email_verified: true` (or
  `trustUnverifiedEmail`), GitHub's primary verified email, SAML's asserted email, LDAP's `mail`.
- **The first person to sign in with GitHub becomes admin** (issue #239), whatever the GitHub realm's
  rules say, and stays admin while that realm is on — across restarts and realms set from the
  environment. The hopper records them once, as `githubAdmin` (the realm and the GitHub user id) in
  [the sign-in config](#the-sign-in-config-from-the-cli); everyone after them gets what the rules grant.
  Only a hopper nobody has signed in to with GitHub yet records one: one where someone already has
  makes nobody admin this way. Sign in with GitHub yourself before you let anyone else reach the UI.
  To take it back, remove `githubAdmin` from the record with the CLI and restart.

### Super admins

There are two tiers of admin (issue #242). The first person to sign in with GitHub is a **super admin**;
every other admin is a regular admin. Settings → Sign-in → **Admins** lists everyone who has signed in,
with their role:

- **Any admin** can make someone admin (**Make admin**): their realm's admin rule gets their subject,
  as if you had added it to the rule yourself. A realm set from the environment takes the environment's
  rules again at the next start.
- **A super admin** can also make someone super admin (**Make super admin**), or hand their own super
  admin over (**Hand over super admin**): the other person becomes super admin, and you stay admin. A
  super admin is admin whatever their realm's rules say, while that realm is on.
- **A regular admin** can do neither, and no change of theirs may change who is super admin: turning
  off or removing the realm a super admin signs in with is refused.

A device link or a new user's login link signs in as admin, never as super admin. The record keeps the
super admins as `superAdmins` (each a realm and a subject); absent, the first GitHub admin is the one. After
a lockout, set it with the CLI as below.

What fills each field:

| field | LDAP | OIDC | GitHub | SAML |
|---|---|---|---|---|
| subject | `attributes.subject`, else the DN | `sub` | numeric user id | NameID |
| username | `attributes.username` | `claims.username` | login | `attributes.username`, else NameID |
| email | `attributes.email` | `claims.email` if verified | primary verified email | `attributes.email` |
| groups | `attributes.groups`, plus `groupSearch` | `claims.groups` | none | `attributes.groups` |

A UI role is not a plugin role: see `docs/glossary.md`.

A role acts only inside the session's own user: an admin changes their own plugins, machines,
routing, webhooks, rules and the queue gate, never another user's. What all users share is the
instance admin's (below).

### The instance admin

There is no special admin login (issue #240). What all users share is the **instance admin**'s: a
session with role `admin` that signed in through a realm (or no sign-in) — the first person to sign in
with GitHub, any [super admin](#super-admins), anyone made admin in Settings → Sign-in → Admins or by a
role rule. A login code is no admin login: it signs in with role `admin` inside its own user, and is the
instance admin's only when that user is a super admin's — their own device link — or, while no super
admin's realm is on, the oldest user's (a hopper from before: its default admin account `admin`).

Only the instance admin:

- changes sign-in realms and the admins, and reads them (`GET /api/realms`, Settings → Sign-in);
- adds users and hands out their login links, and lists the users (`GET /api/users`, Users & access → Users);
- reads the totals across users (`GET /api/instance`, issue #241) — counts and sums, never one user's work;
- applies updates and changes their settings;
- installs and removes plugins from the plugin store.

Everyone else with role `admin` — a user added by login link, a device link of anyone but a super admin —
sets up their own user (plugins, machines, routing, webhooks, the rules, the queue gate, their GitHub
connection, device links) and is refused (403) the rest. Nobody, the instance admin included, reads
another user's work ([What an admin sees](design.md#what-an-admin-sees-issue-221-2026-10-06)). A loopback
request without a session reads the instance's reads as before.

## Who signs in as which user

One hopper can work for several people (issue #158, `docs/design.md` "Users: one hopper, separate
users"). Each **user** has their own jobs, questions, events, machines, plugins, routing, rules,
webhooks and credentials; nobody sees or touches another user's. **Each person gets a whole
environment of their own**: a new hopper holds no user, and the first sign-in of each identity makes
its user (issue #238). A hopper from before keeps its **default admin account**, `admin`, which holds
everything from before there were several (an earlier hopper's `owner` became `admin` on update, issue
#220); it is reached through the identities linked to it until the first GitHub admin signs in as a
user of their own, and then it is folded into that user at the next start (below).

| sign-in | user |
|---|---|
| login code | the user it was minted for: a device link is for the session's own user; a new user's login link for that user |
| no sign-in (`none`) | its own user, made by its first visitor (on a hopper from before: `admin`, which it signed in as there) |
| a realm (LDAP, OIDC, GitHub, SAML, gateway) or a local account | the user its identity (realm and subject) is linked to; the **first** sign-in of an identity a role rule lets in signs in as the user known by its verified email (issue #1380), else creates a new user for it, named after its username, else its name, else its email (made unique: `ada`, `ada 2`); either way it links it |

**Identity keyed by email (issue #1380).** Each user keeps the verified email it is known by: a local account's email,
or the first email a realm vouches for at a sign-in (OIDC only with `email_verified`, GitHub its primary verified
email). A second identity with that email — another realm, or the same provider with a new subject — signs in as the
same user. Users & access → Users shows each user's email.

**Move from a GitHub sign-in to a local account or SSO.** A person who signed in with GitHub keeps their user, their
work and their GitHub connection (now a source in Sources):

1. They sign in with GitHub once on this version, so their user takes their primary verified GitHub email. Settings →
   Users shows it.
2. The operator adds a local account of that email: `hopper local-account add <email>`, the password on stdin. Or the
   admin sets up an OIDC realm whose provider vouches for that email.
3. They sign in with it. The session is their user; Sources shows GitHub as connected.

An admin cannot add a local account of another user's email in Settings → Sign-in (409): that would be a way into that
user's work (issue #221). The operator CLI can, as it can every other change to the database.

- An admin adds a user from **Users & access → Users** (or `hopper user add <name>`) and hands over the
  one-time login link it shows.
- A user added later reads its secrets under its own prefix: a plugin option naming `GITHUB_TOKEN`
  reads `HOPPER_USER_<ID>_GITHUB_TOKEN` (or its `_FILE`), so set the variable for that user in the
  daemon's environment. `admin` reads the names as they are.
- Its `gh` and `claude` logins are its own: they live in `<work dir>/users/<id>/gh` and `…/claude`.
  Log it in to GitHub from its own Sources view.
- An identity that signed in before there were several users is linked to `admin` when its session
  was still stored; one whose sessions had all expired gets a new user at its next sign-in.
- **The leftover `admin` goes into the first GitHub admin's user** (issue #265). On a hopper from before,
  once the first GitHub admin has signed in as a user of their own, every start folds `admin` into that
  user before any user's work starts: one user is left, with that user's id and name, holding both
  users' jobs, questions, decisions, events and webhooks, and every sign-in, session and login code of
  either. It keeps `admin`'s work dir, secret prefix and machines, so `admin`'s running jobs and their
  panes go on; where both had the same lane, webhook name, setting or config record, `admin`'s stays;
  the plugins config gains the instances only that user had; their GitHub connection is theirs. The log
  says `the leftover user admin is folded into <id>`. Nothing happens while no GitHub admin is
  recorded, or when they sign in as `admin` itself.
- **Moving work to the user a person signs in as** (issue #212): `hopper user transfer <from> <to>`,
  with the daemon stopped. `<to>` takes over everything `<from>` holds: `<to>`'s sign-ins (realm
  links), sessions and login codes move onto `<from>`'s record, which takes `<to>`'s name; `<to>`'s
  own record and schema are removed. The record keeps its id, schema, work dir, secret prefix and
  herdr session, so running jobs and their panes are untouched. Refused while a daemon holds the
  database, and when `<to>` has jobs, questions, decisions or webhooks of its own; its config,
  settings and events go with its schema. Typical use: `admin` signed in by login code only, and the
  same person signs in later with GitHub, as a new user — after the transfer, signing in with GitHub
  (from any device) reaches the work.

  ```sh
  systemctl --user stop hopper
  hopper user transfer admin <user id>
  systemctl --user start hopper
  ```

## The sign-in origin and a public URL

An OIDC or SAML realm's identity provider sends the browser back to one fixed address, the **sign-in origin**:

- `HOPPER_PUBLIC_URL` when set (origin only: `https://hopper.example.com`), else
- `http://localhost:<port>` — fine for one machine; most providers accept `localhost` redirects.

Register these with the identity provider (`<origin>` = the sign-in origin, `<name>` = the realm's
name; Settings → Sign-in shows them for each realm):

| | URL |
|---|---|
| redirect / callback URI (OIDC) | `<origin>/ui/auth/<name>/callback` |
| assertion consumer service, HTTP-POST (SAML) | `<origin>/ui/auth/<name>/callback` |
| SP entity id and metadata (SAML) | `<origin>/ui/auth/<name>/metadata` |

Sign-in starts and ends on the sign-in origin. A browser on another address (a LAN name) is pointed
there first.

**Behind a reverse proxy.** Give the hopper its public URL, then restart it. A container install gives it at
launch (`export HOPPER_PUBLIC_URL=…` before `podman compose up -d`, `docs/deploy.md` "In containers, with Podman"); a host
install puts it in `~/.config/hopper/daemon.env` (the unit's `EnvironmentFile`):

```sh
HOPPER_PUBLIC_URL=https://hopper.example.com
```

The daemon then answers to that host as well: the proxy must pass the original `Host` header. A
request on the public host reads `/api/` only with a UI session, and the public origin may post
UI mutations. With the proxy on the same machine the daemon keeps listening on `127.0.0.1` only. A
proxy on another machine: add its address to `HOPPER_LAN_PEERS` (the daemon then listens on
every interface and refuses any other peer).

The proxy must route only requests for the public host to the daemon, with that host as `Host`. A
proxy that forwards any client-chosen `Host` unchanged would let a request claiming
`Host: localhost:4790` read as a local one.

Two more things belong at the proxy:

- **Rate-limit `/ui/auth/`.** Starting a sign-in needs no session; the daemon keeps at most 10 000
  pending sign-ins and drops the oldest past that, so a flood can make a real user start again.
- **Keep the event stream's query out of access logs.** The browser's `EventSource` cannot send
  headers, so `/api/events/stream` carries the session token as `?session=`.

Caddy (TLS included; Caddy logs no access lines unless `log` is set; `rate_limit` needs the
caddy-ratelimit plugin):

```
hopper.example.com {
	reverse_proxy 127.0.0.1:4790
}
```

nginx:

```nginx
limit_req_zone $binary_remote_addr zone=hopper_signin:10m rate=10r/m;

server {
    server_name hopper.example.com;
    # listen 443 ssl; ssl_certificate …; ssl_certificate_key …;

    location / {
        proxy_pass http://127.0.0.1:4790;
        proxy_set_header Host $host;
        proxy_buffering off;              # the event stream must not be buffered
        proxy_read_timeout 1h;
    }
    location /ui/auth/ {
        limit_req zone=hopper_signin burst=20;
        proxy_pass http://127.0.0.1:4790;
        proxy_set_header Host $host;
    }
    location /api/events/stream {
        access_log off;                   # the session token is in the query
        proxy_pass http://127.0.0.1:4790;
        proxy_set_header Host $host;
        proxy_buffering off;
        proxy_read_timeout 1h;
    }
}
```

Use TLS for anything beyond one machine. On a hopper with one user, requests straight to
`127.0.0.1:<port>` stay readable without a session by any process on the host — keep the daemon on a
machine only you and the proxy use. With several users, such a request reads no user's work.

## Identity providers

Each section: what to create at the identity provider, then the realm's fields — fill them in at
**Settings → Sign-in → Add realm**; a field not listed stays empty (its default). Replace `<origin>`
with the sign-in origin. The client secret is typed into the realm's **Client secret** field.

### Google

1. https://console.cloud.google.com/apis/credentials → **Create credentials → OAuth client ID** →
   *Web application*.
2. Authorized redirect URI: `<origin>/ui/auth/google/callback`.
3. Copy the client id and secret.

| field | value |
|---|---|
| Type | OpenID Connect |
| Name | `google` |
| Label | Google |
| Issuer URL | `https://accounts.google.com` |
| Client ID | `1234-abc.apps.googleusercontent.com` |
| Client secret | the client secret |
| Role rules | admin for these emails: `ada@example.com` |


Google sends no groups. For "everyone in our Google Workspace", match the hosted-domain claim
rather than the email domain (a personal Google account can carry a verified address at any domain):
set **Groups claim** to `hd` and add the rule "groups: `example.com`".

### Microsoft Entra ID (OIDC)

1. https://entra.microsoft.com → **App registrations → New registration**, single tenant.
   Redirect URI: *Web*, `<origin>/ui/auth/entra/callback`.
2. **Certificates & secrets → New client secret**.
3. For group rules: **Token configuration → Add groups claim** (security groups; the ID token then
   carries group object ids), or define **App roles** and assign them (claim `roles`).

| field | value |
|---|---|
| Type | OpenID Connect |
| Name | `entra` |
| Label | Microsoft |
| Issuer URL | `https://login.microsoftonline.com/<tenant-id>/v2.0` |
| Client ID | `<application (client) id>` |
| Client secret | the client secret |
| Groups claim | `roles` |
| Role rules | admin for these groups: `Hopper.Admin`; operator for these groups: `Hopper.Operator` |

**Groups claim** `roles` matches on app roles. Leave it empty to match on the groups claim (group
object ids).
Use the tenant-specific issuer, not `common`/`organizations`. Entra does not send `email_verified`:
match on groups, app roles or `usernames` (the UPN in `preferred_username`), not on `emails`.

### Okta (OIDC)

1. Okta admin → **Applications → Create App Integration** → *OIDC*, *Web Application*.
   Sign-in redirect URI: `<origin>/ui/auth/okta/callback`. Assign people or groups.
2. For group rules: in the app's **Sign On** tab, *OpenID Connect ID Token* → Groups claim type
   *Filter*, name `groups`, e.g. *Starts with* `hopper-`.

| field | value |
|---|---|
| Type | OpenID Connect |
| Name | `okta` |
| Label | Okta |
| Issuer URL | `https://<your-org>.okta.com` |
| Client ID | `<client id>` |
| Client secret | the client secret |
| Scopes | `openid email profile groups` |
| Role rules | admin for these groups: `hopper-admins`; operator for these groups: `hopper-operators` |

With a custom authorization server the issuer is `https://<your-org>.okta.com/oauth2/default`.

### Auth0

1. Auth0 dashboard → **Applications → Create Application** → *Regular Web Application*.
   Allowed Callback URLs: `<origin>/ui/auth/auth0/callback`.
2. For role rules: an Action on *Login* that adds the user's roles as a namespaced claim:
   `api.idToken.setCustomClaim('https://hopper.example.com/roles', event.authorization?.roles ?? [])`.

| field | value |
|---|---|
| Type | OpenID Connect |
| Name | `auth0` |
| Label | Auth0 |
| Issuer URL | `https://<tenant>.auth0.com/` |
| Client ID | `<client id>` |
| Client secret | the client secret |
| Groups claim | `https://hopper.example.com/roles` |
| Role rules | admin for these groups: `hopper-admin` |
| Default role | viewer |

Keep the trailing slash of `issuer`: it is part of Auth0's issuer.

### Keycloak (OIDC)

1. Realm → **Clients → Create client**, *OpenID Connect*, client authentication on, standard flow.
   Valid redirect URI: `<origin>/ui/auth/keycloak/callback`.
2. For group rules: the client's dedicated scope → **Add mapper → Group Membership**, token claim
   name `groups`, *Full group path* off, *Add to ID token* on.

| field | value |
|---|---|
| Type | OpenID Connect |
| Name | `keycloak` |
| Label | Keycloak |
| Issuer URL | `https://keycloak.example.com/realms/<realm>` |
| Client ID | `hopper` |
| Client secret | the client secret |
| Role rules | admin for these groups: `hopper-admins`; operator for these groups: `hopper-operators` |

### GitHub

GitHub is how people sign in to the hopper and how it works for them (issue #214). Every hopper has a
`github` realm, a new one too (migration 23 adds it where there is none): **Sign in with GitHub** on the
sign-in page shows a code; the person enters it at `https://github.com/login/device` and approves the
hopper's GitHub App; the page signs them in. Nothing secret is involved — the hopper ships only the app's
public client id. The first person to sign in with GitHub becomes admin (below); the realm's role rules
grant everyone after.

**Straight to GitHub and back, without a code** (issue #258): GitHub's browser sign-in for an app needs the
app's client secret, which the hopper never ships. Give the daemon one and **Sign in with GitHub** sends the
browser to GitHub and back, signed in, on the [sign-in origin](#the-sign-in-origin-and-a-public-url); a
LAN name or a phone that reaches the hopper elsewhere still gets the code (GitHub returns only to a
callback registered on the app), and **Use a code instead** is always a link under the button.
1. In the app's settings (*Developer settings → GitHub Apps → the app*), generate a client secret and add
   the callback `<sign-in origin>/ui/auth/github/callback` (`http://localhost:4790/ui/auth/github/callback`,
   or `https://hopper.example.com/ui/auth/github/callback` behind `HOPPER_PUBLIC_URL`; a realm named other
   than `github` uses its own name). GitHub allows up to 10 callbacks.
2. Give the daemon the secret from its runtime: `HOPPER_GITHUB_CLIENT_SECRET`, or
   `HOPPER_GITHUB_CLIENT_SECRET_FILE` naming a mounted file. It is read at each sign-in (a rotated one counts at
   once), sent only to GitHub, stored nowhere and in no answer.
The flow is the authorization code with PKCE (S256) and the state, through openid-client; the token it
grants becomes the person's connected account, as the code's does. The hopper's own app ships without a
secret, so a hopper on it signs in by code until its operator holds one. The same sign-in **connects** their GitHub: their issues labelled `hopper` become
their jobs, and their jobs act as them on GitHub, with GitHub showing the hopper's app on what they do.
It is the one way the hopper reads GitHub as a person (the gh CLI source is removed, issue #359).

| field | value |
|---|---|
| Type | GitHub |
| Name | `github` |
| Label | GitHub |
| Role rules | admin for these subjects: `583231`; operator for these usernames: `octocat` |

A subject is the numeric user id (`id` in `https://api.github.com/users/<login>`). Prefer subjects for
anything that matters: a GitHub login can be renamed and the old name registered by someone else. Teams
are not read: a group rule matches nothing here.

The hopper's GitHub App is public: any GitHub account or organization installs it, at
https://github.com/apps/hopper-qm/installations/new. It may read and write issues, pull requests and
contents, and read checks, commit statuses and metadata — nothing else (why each: `docs/design.md` "The hopper's app, for everyone").
It reaches only the repositories it is **installed** on. After signing in, the
Sources page lists, for each account it is installed on, the repositories it reaches there and what it may
do there, with a link to choose them, and a link to add it to another account or organization; only where it is installed nowhere does it link to install it. When GitHub cannot say
where it is installed, Sources says why and links to the app's installations on GitHub — never to install it.

Someone signed in at the edge (SSO, SAML, an auth gateway) connects their GitHub from **Sources → GitHub
account → Connect GitHub**, the same code at the same address. That account is then linked to their
user: signing in with it later lands in the same user.

**Running your own GitHub App instead of the hopper's** (a fork, GitHub Enterprise):
https://github.com/settings/apps/new (or the organization's *Developer settings → GitHub Apps*). Homepage
URL: anything. Callback URL: required by the form, never used. Webhook: off. **Enable Device Flow**: on.
Optional features: leave **user-to-server token expiration** on — the hopper renews the 8-hour tokens
with their refresh token (a device flow grant needs no client secret for it). Repository permissions: Issues read/write, Pull
requests read/write, Contents read/write, Checks read, Commit statuses read, Metadata read. Add Workflows read/write if jobs change
`.github/workflows/`, organization Projects read for a `projects` priority on an organization board, or
account Email addresses read for an email on the identity. Where can it be installed: *Only on this
account* for one person or organization, *Any account* for others too. Generate no private key and no client secret.
Set `HOPPER_GITHUB_CLIENT_ID` (the app's client id) and `HOPPER_GITHUB_APP_SLUG`.

### SAML (any identity provider)

hopper is a SAML service provider: SP-initiated sign-in, HTTP-Redirect for the request,
HTTP-POST for the response. Unsolicited (IdP-initiated) responses are refused.

1. Give the IdP these (or the metadata at `<origin>/ui/auth/<name>/metadata`, served once the
   realm is saved and on):
   - entity id / audience: `<origin>/ui/auth/<name>/metadata`
   - assertion consumer service (HTTP-POST): `<origin>/ui/auth/<name>/callback`
2. Have it sign assertions (SHA-256), with a persistent NameID, and send email, display name and
   groups attributes.
3. From the IdP take: its SSO URL (`entryPoint`), signing certificate (`idpCert`) and entity id
   (`idpIssuer`).

| field | value |
|---|---|
| Type | SAML |
| Name | `corp` |
| Label | Corp SSO |
| Sign-on URL | `https://idp.example.com/sso/saml` |
| Identity provider certificate | the certificate, PEM (`-----BEGIN CERTIFICATE-----` …) |
| Identity provider issuer | `https://idp.example.com/metadata` |
| Email attribute | `email` |
| Name attribute | `displayName` |
| Groups attribute | `groups` |
| Role rules | admin for these groups: `hopper-admins` |
| Default role | viewer |

`idpCert` is the PEM on one line, its line breaks written `\n`; the bare base64 alone works too.

### Microsoft Entra ID (SAML)

Entra → **Enterprise applications → New application → Create your own** (non-gallery) → **Single
sign-on → SAML**. Identifier: `<origin>/ui/auth/entra-saml/metadata`; Reply URL:
`<origin>/ui/auth/entra-saml/callback`. Under *Attributes & Claims* add a group claim. Download
*Certificate (Base64)*; *Login URL* is the entry point, *Microsoft Entra Identifier* the issuer.

| field | value |
|---|---|
| Type | SAML |
| Name | `entra-saml` |
| Label | Microsoft |
| Sign-on URL | `https://login.microsoftonline.com/<tenant-id>/saml2` |
| Identity provider certificate | the certificate, PEM (`-----BEGIN CERTIFICATE-----` …) |
| Identity provider issuer | `https://sts.windows.net/<tenant-id>/` |
| Email attribute | `http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress` |
| Name attribute | `http://schemas.microsoft.com/identity/claims/displayname` |
| Groups attribute | `http://schemas.microsoft.com/ws/2008/06/identity/claims/groups` |
| Role rules | admin for these groups: `<group object id>` |

### Okta (SAML)

Okta admin → **Create App Integration → SAML 2.0**. Single sign-on URL:
`<origin>/ui/auth/okta-saml/callback`; Audience URI: `<origin>/ui/auth/okta-saml/metadata`.
Attribute statements `email` → `user.email`, `displayName` → `user.displayName`; group attribute
statement `groups`, filter e.g. *Starts with* `hopper-`. From *View SAML setup instructions* take
the SSO URL, issuer and certificate.

| field | value |
|---|---|
| Type | SAML |
| Name | `okta-saml` |
| Label | Okta |
| Sign-on URL | `https://<your-org>.okta.com/app/<app>/<id>/sso/saml` |
| Identity provider certificate | the certificate, PEM (`-----BEGIN CERTIFICATE-----` …) |
| Identity provider issuer | `http://www.okta.com/<id>` |
| Role rules | operator for these groups: `hopper-operators` |

### Keycloak (SAML)

Realm → **Clients → Create client**, *SAML*, client id `<origin>/ui/auth/keycloak-saml/metadata`.
Valid redirect URI and *Assertion Consumer Service POST Binding URL*:
`<origin>/ui/auth/keycloak-saml/callback`. *Sign assertions* on. Mappers: *User Property* `email`
→ attribute `email`; *Group list* → attribute `groups`, full path off. The realm's certificate is
in `https://keycloak.example.com/realms/<realm>/protocol/saml/descriptor`.

| field | value |
|---|---|
| Type | SAML |
| Name | `keycloak-saml` |
| Label | Keycloak |
| Sign-on URL | `https://keycloak.example.com/realms/<realm>/protocol/saml` |
| Identity provider certificate | the certificate, PEM (`-----BEGIN CERTIFICATE-----` …) |
| Identity provider issuer | `https://keycloak.example.com/realms/<realm>` |
| Role rules | admin for these groups: `hopper-admins` |

## Sessions and logout

The same for every realm, no sign-in and the login code:

- A session is a random token in the browser's `localStorage` for the exact origin, sent as the
  `x-hopper-session` header. The daemon stores only its SHA-256, with the role, the identity and the
  user it acts for.
- It is the hopper's own, never the identity provider's token: no realm keeps the provider's access, ID or
  refresh token for it (an OIDC realm reads who signed in and drops them). It survives daemon restarts.
- **Every request renews it** (written at most once a minute). It ends after the **idle timeout** without a
  request (default 168 hours, 7 days), and at the **longest a session lasts** however much it is used
  (default 720 hours, 30 days). Both are set in **Settings → Sign-in → Sessions**, or the sign-in config's
  `sessions: { idleHours, maxHours }`; the idle timeout is at most the maximum, both at most 8760 hours. A
  change applies at once to every session there is, without a restart. An open page counts as use: it reads
  the daemon while it is shown. `HOPPER_UI_SESSION_HOURS` is no longer read.
- A session a [gateway realm](#behind-an-auth-gateway) made renews only while the gateway's token checks out.
- **When a session ends while the page is open**, the page notices at its next call or within a minute,
  and goes straight to sign-in with the realm the session was made with: the identity provider of an OIDC
  or SAML realm (or GitHub, when the hopper can send the browser there), the gateway (in place, when it
  still has the person signed in), or the sign-in page for a directory, a GitHub code or the login code. Signed in, it opens the page you were on.
- **Every end has a reason**, logged to the journal (`hopper: UI session ended (<reason>): …`) and recorded as
  the event `ui_session.ended` of the session's user ([events](events.md)): `expired-idle`,
  `expired-absolute`, `refresh-refused` and `provider-unreachable` (a gateway realm's), `realm-changed` (the
  change below), `connection-ended` (only in events recorded before issue #1380: signed in with GitHub, and the GitHub
  connection ended) and `logout`. A GitHub connection that ends no longer ends a session: GitHub is marked
  as needing a new connection (the header says **GitHub: reconnect needed**), and you connect it again
  from Sources, signed in with GitHub or not. A request carrying a token the hopper holds no session for (it ended earlier,
  the database was reset, or it is another hopper's) is logged once. Read them to tell why someone was
  sent back to sign-in: `journalctl --user -u hopper | grep 'UI session'`.
- **Sign out** (in the user menu, under your initials) ends the hopper session. It does not sign you out of the
  identity provider: signing in again may need no password.
- Every change saved in Settings → Sign-in, and every start, applies the sign-in config to the stored
  sessions: a realm removed or turned off, no sign-in turned off, or an
  account no rule grants a role any more, loses its session (`realm-changed`); a changed rule (or `none` role) changes its role. To cut someone off at once: change the realm in Settings → Sign-in.
- Other ways a browser loses its session: another address than the one it signed in on (the token is kept
  per exact origin), cleared site data, or a database reset.
- Sign-ins, refusals and logouts are logged to the journal
  (`journalctl --user -u hopper | grep 'UI session\|sign-in'`).

## Troubleshooting

| symptom | cause |
|---|---|
| Daemon will not start, or Settings refuses a change: `invalid sign-in config: realms.0.…` | The named field of the first realm (`realms.1` the second, …) is wrong; the message says how. |
| `realms.0.clientSecret: …` or `realms.0.bindPassword: …` | The realm is on without its secret: type it into the field, or save the realm turned off until you have it. |
| `invalid sign-in environment: HOPPER_SIGN_IN_…` | A sign-in variable the hopper cannot use; the message names it and says why ([Sign-in from the environment](#sign-in-from-the-environment)). |
| `environment variable … is not set; the realm's secret is taken from it into the database once` | A realm from before still names its secret's variable, and the daemon's environment lacks it: set it for one start, or turn the realm off with `hopper config set sign-in` and type the secret in Settings. |
| "this change would end your own admin session" | You signed in with the realm (or the login code) the change turns off, or the change lowers your own role. Sign in as an admin another way, then make the change. |
| Nobody can sign in as an admin any more | Give yourself admin with a role rule, from [the sign-in config from the CLI](#the-sign-in-config-from-the-cli) or the environment, and restart. |
| LDAP: "sign-in could not be checked: <realm>: …" | The directory did not answer, or the search account's bind failed: check `url`, the certificate (`NODE_EXTRA_CA_CERTS`), `bindDn` and its password. |
| LDAP: "wrong email, username or password" for a real account | `userFilter` under `userBase` finds no entry, or finds two. Try the filter with `ldapsearch -H <url> -D <bindDn> -W -b <userBase> '<filter>'`. |
| LDAP: groups do not match | Group values are full DNs, compared exactly, one per line in the rule. No `memberOf` on the entry: set a group search base. |
| Sources: "the GitHub account … has no verified email …, the email you signed in with" | The source email match is on, and the account does not have that email verified at GitHub. Add and verify the email at https://github.com/settings/emails, then connect again. Or the instance admin turns the match off in Settings → Sign-in. |
| Sources: "GitHub did not show the verified emails of …" | The hopper's app cannot read the account's email addresses. Approve the app's email permission at GitHub, or the instance admin turns the source email match off. |
| Sources: "GitHub refused the token: Bad credentials" | The personal access token is wrong, expired or deleted. Make a new one at https://github.com/settings/tokens, then connect with it. |
| Sources: GitHub "sign-in expired", and the last error says it "no longer has the verified email" | The account lost the email it was connected for (the source email match, checked at each renewal). Verify the email at GitHub again, then connect again. |
| 429 "too many sign-in attempts" | Over 20 sign-in attempts a minute from one address. Wait a minute. |
| "Sign in on the sign-in address" | The page is open on another address than the sign-in origin. Open the origin shown. |
| The identity provider says the redirect URI does not match | Register exactly `<origin>/ui/auth/<name>/callback`; check `HOPPER_PUBLIC_URL`. |
| OIDC: "sign-in failed: JWT signature verification failed" or "no applicable keys found" | The ID token is signed with a key the issuer does not publish at its `jwks_uri`, or with `HS256`. Set the client to sign with `RS256` or `ES256`. Just after a key rotation, try again in a minute ([How an OIDC sign-in is checked](#how-an-oidc-sign-in-is-checked)). |
| OIDC: "sign-in failed: unexpected JWT claim value encountered: …" | The message names the claim: `iss` (the issuer URL differs from the one in the token, often a trailing `/`), `aud` (the client ID is wrong), `nonce`, or the times (the clocks differ). |
| "signed in, but the sign-in config grants this account no role" | No rule matched. The journal line names the account; for OIDC check that the email is verified or match on groups. |
| "signed in at the gateway, but … grants this account no role (…)" | No rule matched the gateway's token. The message lists the subject, username (and its claim), email and groups the rules can match ([Behind an auth gateway](#behind-an-auth-gateway)). No admin at all on a gateway-only hopper: [The first gateway admin](#the-first-gateway-admin). |
| "unknown or expired sign-in; start again" | The sign-in took over 10 minutes, the daemon restarted meanwhile, or the callback was opened twice. |
| "another browser began it" | The callback page ran in a browser (or private window) other than the one that clicked *Sign in*. |
| SAML "Invalid signature" | `idpCert` is not the IdP's current signing certificate, or the IdP signs only the response — sign the assertion. |
| 421 through the proxy | The proxy rewrites `Host`; pass the original host. |
| Sent back to sign-in sooner than expected | The journal line `UI session ended (<reason>)` says why ([Sessions and logout](#sessions-and-logout)). `expired-idle`/`expired-absolute`: raise the session lengths. `refresh-refused` behind a gateway: the gateway stopped forwarding a valid token — turn its token refresh on and check its refresh token lifetime. No such line, but `a request carried a UI session token this hopper holds no session for`: the session ended earlier, the database was reset, or the page is on another address. |
