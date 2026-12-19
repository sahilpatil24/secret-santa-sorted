// Secret Santa, Sorted - frontend. No build step, no dependencies.
// All user-supplied text is inserted with textContent (never innerHTML), so names and wishlists cannot inject markup.
const cfg = window.CONFIG ?? {};
const SESSION_KEY = "santa.session";

/* ---------- tiny DOM helper ---------- */
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
};
const main = document.getElementById("main");
const mount = (...nodes) => {
  main.replaceChildren(...nodes.flat().filter((n) => n != null && n !== false));
  main.focus({ preventScroll: true });
  window.scrollTo(0, 0);
};

let flashTimer;
function flash(message, kind = "info") {
  const box = document.getElementById("status");
  box.replaceChildren(h("div", { class: `msg ${kind}` }, message));
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => box.replaceChildren(), 6000);
}
async function attempt(fn) {
  try {
    return await fn();
  } catch (e) {
    flash(e.message || "Something went wrong.", "error");
    return undefined;
  }
}
function confirmButton(label, confirmLabel, action, cls = "") {
  const b = h("button", { type: "button", class: cls }, label);
  let timer;
  b.addEventListener("click", () => {
    if (!b.dataset.armed) {
      b.dataset.armed = "1";
      b.textContent = confirmLabel;
      b.classList.add("primary");
      timer = setTimeout(() => {
        delete b.dataset.armed;
        b.textContent = label;
        b.classList.remove("primary");
      }, 5000);
      return;
    }
    clearTimeout(timer);
    action();
  });
  return b;
}

/* ---------- session and sign-in ---------- */
const loadSession = () => {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY));
  } catch {
    return null;
  }
};
const saveSession = (s) => localStorage.setItem(SESSION_KEY, JSON.stringify(s));
const clearSession = () => localStorage.removeItem(SESSION_KEY);

function jwtClaims(token) {
  const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
  return JSON.parse(decodeURIComponent(escape(atob(part))));
}

async function cognito(target, payload) {
  const res = await fetch(`https://cognito-idp.${cfg.region}.amazonaws.com/`, {
    method: "POST",
    headers: {
      "content-type": "application/x-amz-json-1.1",
      "x-amz-target": `AWSCognitoIdentityProviderService.${target}`,
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const friendly = {
      UsernameExistsException:
        "An account with this email already exists. Sign in instead.",
      NotAuthorizedException: "Wrong email or password.",
      CodeMismatchException:
        "That code is not right. Check the email and try again.",
      ExpiredCodeException: "That code has expired. Request a new one.",
      InvalidPasswordException:
        "Use at least 8 characters with an upper-case letter, a lower-case letter and a number.",
    }[data.__type?.split("#").pop()];
    const err = new Error(friendly ?? data.message ?? "Sign-in failed.");
    err.type = data.__type?.split("#").pop();
    throw err;
  }
  return data;
}

function sessionFromAuth(result, fallbackRefresh) {
  const idToken = result.IdToken;
  const c = jwtClaims(idToken);
  return {
    idToken,
    refreshToken: result.RefreshToken ?? fallbackRefresh,
    exp: c.exp * 1000,
    name: c.name || String(c.email).split("@")[0],
    email: c.email,
  };
}

async function authHeader() {
  let s = loadSession();
  if (!s) throw new Error("Please sign in.");
  if (s.dev) return `Dev ${s.id}:${encodeURIComponent(s.name)}`;
  if (s.exp - Date.now() < 60_000) {
    try {
      const out = await cognito("InitiateAuth", {
        AuthFlow: "REFRESH_TOKEN_AUTH",
        ClientId: cfg.clientId,
        AuthParameters: { REFRESH_TOKEN: s.refreshToken },
      });
      s = sessionFromAuth(out.AuthenticationResult, s.refreshToken);
      saveSession(s);
    } catch {
      signOut();
      throw new Error("Your session expired. Please sign in again.");
    }
  }
  return s.idToken;
}

function signOut() {
  clearSession();
  renderNav();
  route();
}

/* ---------- API ---------- */
async function api(method, path, body) {
  const res = await fetch(`${cfg.apiUrl}${path}`, {
    method,
    headers: {
      authorization: await authHeader(),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    signOut();
    throw new Error("Please sign in again.");
  }
  if (!res.ok)
    throw new Error(data.message ?? `Request failed (${res.status}).`);
  return data;
}

/* ---------- formatting ---------- */
const money = (amount, currency) => {
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    return `${amount} ${currency}`;
  }
};
const longDate = (d) =>
  new Date(`${d}T00:00:00`).toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    year: "numeric",
  });

/* ---------- screens ---------- */
function renderNav() {
  const nav = document.getElementById("nav");
  const s = loadSession();
  nav.replaceChildren(
    ...(s
      ? [
          h("span", {}, s.name),
          h("button", { type: "button", onclick: signOut }, "Sign out"),
        ]
      : []),
  );
}

function authScreen() {
  let mode = cfg.devAuth ? "dev" : "in";
  let pending = null;
  const root = h("div");

  const field = (label, name, type = "text", extra = {}) => [
    h("label", { for: name }, label),
    h("input", { id: name, name, type, required: true, ...extra }),
  ];
  const val = (form, n) => form.elements[n].value.trim();

  function render() {
    const tabs =
      cfg.devAuth || mode === "confirm"
        ? null
        : h(
            "div",
            { class: "tabs", role: "tablist" },
            h(
              "button",
              {
                type: "button",
                role: "tab",
                "aria-selected": mode === "in",
                onclick: () => {
                  mode = "in";
                  render();
                },
              },
              "Sign in",
            ),
            h(
              "button",
              {
                type: "button",
                role: "tab",
                "aria-selected": mode === "up",
                onclick: () => {
                  mode = "up";
                  render();
                },
              },
              "Create account",
            ),
          );
    let form;
    if (mode === "dev") {
      form = h(
        "form",
        {
          onsubmit: (e) => {
            e.preventDefault();
            const name = val(e.target, "name");
            saveSession({
              dev: true,
              id:
                name
                  .toLowerCase()
                  .replace(/[^a-z0-9]+/g, "-")
                  .slice(0, 40) || "guest",
              name,
            });
            renderNav();
            route();
          },
        },
        h(
          "p",
          { class: "banner" },
          "Local test mode. Type any name to sign in as that person. Open a private window to be a second person.",
        ),
        field("Your name", "name"),
        h(
          "div",
          { class: "row" },
          h("button", { class: "primary" }, "Continue"),
        ),
      );
    } else if (mode === "in") {
      form = h(
        "form",
        {
          onsubmit: (e) =>
            attempt(async () => {
              e.preventDefault();
              const email = val(e.target, "email");
              const password = e.target.elements.password.value;
              try {
                const out = await cognito("InitiateAuth", {
                  AuthFlow: "USER_PASSWORD_AUTH",
                  ClientId: cfg.clientId,
                  AuthParameters: { USERNAME: email, PASSWORD: password },
                });
                saveSession(sessionFromAuth(out.AuthenticationResult));
                renderNav();
                route();
              } catch (err) {
                if (err.type === "UserNotConfirmedException") {
                  pending = { email, password };
                  await cognito("ResendConfirmationCode", {
                    ClientId: cfg.clientId,
                    Username: email,
                  });
                  mode = "confirm";
                  render();
                  flash("We sent you a new code.");
                } else throw err;
              }
            }),
        },
        field("Email", "email", "email", { autocomplete: "username" }),
        field("Password", "password", "password", {
          autocomplete: "current-password",
        }),
        h(
          "div",
          { class: "row" },
          h("button", { class: "primary" }, "Sign in"),
        ),
      );
    } else if (mode === "up") {
      form = h(
        "form",
        {
          onsubmit: (e) =>
            attempt(async () => {
              e.preventDefault();
              const email = val(e.target, "email");
              const password = e.target.elements.password.value;
              const name = val(e.target, "name");
              await cognito("SignUp", {
                ClientId: cfg.clientId,
                Username: email,
                Password: password,
                UserAttributes: [{ Name: "name", Value: name }],
              });
              pending = { email, password };
              mode = "confirm";
              render();
            }),
        },
        field("Your name", "name", "text", {
          maxlength: 40,
          autocomplete: "name",
        }),
        field("Email", "email", "email", { autocomplete: "username" }),
        field("Password", "password", "password", {
          minlength: 8,
          autocomplete: "new-password",
        }),
        h(
          "p",
          { class: "muted" },
          "At least 8 characters, with a capital letter, a small letter and a number.",
        ),
        h(
          "div",
          { class: "row" },
          h("button", { class: "primary" }, "Create account"),
        ),
      );
    } else {
      form = h(
        "form",
        {
          onsubmit: (e) =>
            attempt(async () => {
              e.preventDefault();
              await cognito("ConfirmSignUp", {
                ClientId: cfg.clientId,
                Username: pending.email,
                ConfirmationCode: val(e.target, "code"),
              });
              const out = await cognito("InitiateAuth", {
                AuthFlow: "USER_PASSWORD_AUTH",
                ClientId: cfg.clientId,
                AuthParameters: {
                  USERNAME: pending.email,
                  PASSWORD: pending.password,
                },
              });
              saveSession(sessionFromAuth(out.AuthenticationResult));
              renderNav();
              route();
            }),
        },
        h(
          "p",
          {},
          `We emailed a 6-digit code to ${pending.email}. Enter it to finish.`,
        ),
        field("Code", "code", "text", {
          inputmode: "numeric",
          autocomplete: "one-time-code",
        }),
        h(
          "div",
          { class: "row" },
          h("button", { class: "primary" }, "Confirm and sign in"),
          h(
            "button",
            {
              type: "button",
              onclick: () =>
                attempt(async () => {
                  await cognito("ResendConfirmationCode", {
                    ClientId: cfg.clientId,
                    Username: pending.email,
                  });
                  flash("New code sent.");
                }),
            },
            "Send a new code",
          ),
        ),
      );
    }
    root.replaceChildren(tabs, form);
  }
  render();
  mount(
    h("h1", {}, "Who did you draw? Only you will know."),
    h(
      "p",
      { class: "lede" },
      "Run a gift exchange for friends in different cities. Set a budget, share a wishlist privately, and let the app handle the draw, including the people who cannot draw each other.",
    ),
    root,
  );
}

async function homeScreen() {
  const groups = await api("GET", "/groups");
  mount(
    h("h1", {}, "Your exchanges"),
    groups.length
      ? h(
          "ul",
          { class: "list panel" },
          groups.map((g) =>
            h("li", {}, h("a", { href: `#/g/${g.groupId}` }, g.name)),
          ),
        )
      : h(
          "p",
          { class: "lede" },
          "You are not in any exchange yet. Start one, or join with a code a friend sent you.",
        ),
    h(
      "div",
      { class: "row" },
      h("a", { class: "button primary", href: "#/new" }, "Start an exchange"),
      h("a", { class: "button", href: "#/join" }, "Join with a code"),
    ),
  );
}

function newGroupScreen() {
  const s = loadSession();
  mount(
    h("h1", {}, "Start an exchange"),
    h(
      "form",
      {
        class: "panel",
        onsubmit: (e) =>
          attempt(async () => {
            e.preventDefault();
            const f = e.target.elements;
            const out = await api("POST", "/groups", {
              name: f.name.value,
              budget: Number(f.budget.value),
              currency: f.currency.value,
              exchangeDate: f.date.value || undefined,
              displayName: f.me.value,
            });
            location.hash = `#/g/${out.groupId}`;
          }),
      },
      h("label", { for: "name" }, "Name of the exchange"),
      h("input", {
        id: "name",
        name: "name",
        required: true,
        maxlength: 60,
        placeholder: "Christmas 2026 with the old hostel gang",
      }),
      h(
        "div",
        { class: "grid2" },
        h(
          "div",
          {},
          h("label", { for: "budget" }, "Budget per gift"),
          h("input", {
            id: "budget",
            name: "budget",
            type: "number",
            min: 1,
            required: true,
            value: 1000,
          }),
        ),
        h(
          "div",
          {},
          h("label", { for: "currency" }, "Currency"),
          h(
            "select",
            { id: "currency", name: "currency" },
            ["INR", "USD", "EUR", "GBP", "AED", "AUD", "CAD", "SGD"].map((c) =>
              h("option", { value: c }, c),
            ),
          ),
        ),
      ),
      h("label", { for: "date" }, "Exchange date (optional)"),
      h("input", { id: "date", name: "date", type: "date" }),
      h("label", { for: "me" }, "Your name in this group"),
      h("input", {
        id: "me",
        name: "me",
        required: true,
        maxlength: 40,
        value: s?.name ?? "",
      }),
      h(
        "div",
        { class: "row" },
        h("button", { class: "primary" }, "Create exchange"),
      ),
    ),
  );
}

function joinScreen(code = "") {
  const s = loadSession();
  mount(
    h("h1", {}, "Join an exchange"),
    h(
      "form",
      {
        class: "panel",
        onsubmit: (e) =>
          attempt(async () => {
            e.preventDefault();
            const out = await api("POST", "/groups/join", {
              joinCode: e.target.elements.code.value,
              displayName: e.target.elements.me.value,
            });
            location.hash = `#/g/${out.groupId}`;
          }),
      },
      h("label", { for: "code" }, "Join code"),
      h("input", {
        id: "code",
        name: "code",
        required: true,
        maxlength: 12,
        value: code,
        autocapitalize: "characters",
      }),
      h("label", { for: "me" }, "Your name in this group"),
      h("input", {
        id: "me",
        name: "me",
        required: true,
        maxlength: 40,
        value: s?.name ?? "",
      }),
      h("div", { class: "row" }, h("button", { class: "primary" }, "Join")),
    ),
  );
}

async function groupScreen(id) {
  const reload = () => groupScreen(id);
  const g = await api("GET", `/groups/${id}`);
  const open = g.status === "open";
  const drawn = g.status === "drawn" || g.status === "repairing";
  const shareLink = `${location.origin}${location.pathname}#/join/${g.joinCode}`;

  const wishlistForm = h(
    "form",
    {
      class: "panel",
      onsubmit: (e) =>
        attempt(async () => {
          e.preventDefault();
          const items = e.target.elements.items.value
            .split("\n")
            .map((x) => x.trim())
            .filter(Boolean);
          await api("PUT", `/groups/${id}/wishlist`, {
            items,
            note: e.target.elements.note.value,
          });
          flash("Wishlist saved. Only the person who draws you will see it.");
        }),
    },
    h("h3", {}, "Your wishlist"),
    h(
      "p",
      { class: "muted" },
      "One idea per line. Only the person who draws you can see this.",
    ),
    h("label", { for: "items" }, "Ideas"),
    h(
      "textarea",
      { id: "items", name: "items", maxlength: 3000 },
      g.me.wishlist.items.join("\n"),
    ),
    h("label", { for: "note" }, "Anything to avoid (optional)"),
    h("input", {
      id: "note",
      name: "note",
      maxlength: 300,
      value: g.me.wishlist.note,
    }),
    h(
      "div",
      { class: "row" },
      h("button", { class: "primary" }, "Save wishlist"),
    ),
  );

  const people = h(
    "div",
    { class: "panel" },
    h("h3", {}, `People (${g.members.length})`),
    h(
      "ul",
      { class: "list" },
      g.members.map((m) => {
        const self = m.id === g.me.id;
        const label = self ? `${m.displayName} (you)` : m.displayName;
        let action = null;
        if (g.isOrganizer && !self)
          action = confirmButton(
            "Remove",
            "Confirm remove",
            () =>
              attempt(async () => {
                await api("DELETE", `/groups/${id}/members/${m.id}`);
                flash(drawn ? "Removed. The draw was patched." : "Removed.");
                reload();
              }),
            "quiet",
          );
        if (self && !m.isOrganizer)
          action = confirmButton(
            "Leave",
            "Confirm leave",
            () =>
              attempt(async () => {
                await api("DELETE", `/groups/${id}/members/${m.id}`);
                location.hash = "#/";
              }),
            "quiet",
          );
        return h(
          "li",
          {},
          h(
            "span",
            {},
            label,
            m.isOrganizer ? " (organizer)" : "",
            h(
              "span",
              { class: "muted" },
              m.hasWishlist ? " - wishlist added" : " - no wishlist yet",
            ),
          ),
          action,
        );
      }),
    ),
  );

  const parts = [
    h("h1", {}, g.name),
    h(
      "p",
      { class: "lede" },
      `Budget ${money(g.budget, g.currency)} per gift.`,
      g.exchangeDate
        ? ` Gifts are exchanged on ${longDate(g.exchangeDate)}.`
        : "",
    ),
  ];
  if (g.resetReason)
    parts.push(
      h(
        "p",
        { class: "banner warn" },
        `${g.resetReason} The organizer needs to run the draw again.`,
      ),
    );
  if (drawn)
    parts.push(
      h(
        "div",
        { class: "banner" },
        h("p", {}, "The draw is done. Your match is ready."),
        h(
          "a",
          { class: "button primary", href: `#/g/${id}/draw` },
          "Open my draw",
        ),
      ),
    );
  else
    parts.push(
      h(
        "p",
        { class: "banner" },
        "The draw has not been run yet. Add your wishlist while you wait.",
      ),
    );
  if (open)
    parts.push(
      h(
        "div",
        { class: "panel" },
        h("h3", {}, "Invite friends"),
        h("p", { class: "joincode" }, g.joinCode),
        h(
          "div",
          { class: "row" },
          h(
            "button",
            {
              type: "button",
              onclick: () =>
                navigator.clipboard?.writeText(shareLink).then(
                  () => flash("Invite link copied."),
                  () => flash(shareLink),
                ),
            },
            "Copy invite link",
          ),
        ),
      ),
    );
  parts.push(wishlistForm, people);

  if (g.isOrganizer) {
    const others = g.members;
    const ruleForm =
      open && others.length >= 2
        ? h(
            "form",
            {
              onsubmit: (e) =>
                attempt(async () => {
                  e.preventDefault();
                  const f = e.target.elements;
                  await api("POST", `/groups/${id}/rules`, {
                    a: f.a.value,
                    b: f.b.value,
                    directed: f.directed.checked,
                  });
                  reload();
                }),
            },
            h(
              "div",
              { class: "grid2" },
              h(
                "div",
                {},
                h("label", { for: "a" }, "Person"),
                h(
                  "select",
                  { id: "a", name: "a" },
                  others.map((m) =>
                    h("option", { value: m.id }, m.displayName),
                  ),
                ),
              ),
              h(
                "div",
                {},
                h("label", { for: "b" }, "Cannot draw"),
                h(
                  "select",
                  { id: "b", name: "b" },
                  others.map((m, i) =>
                    h(
                      "option",
                      { value: m.id, selected: i === 1 },
                      m.displayName,
                    ),
                  ),
                ),
              ),
            ),
            h(
              "label",
              { class: "check" },
              h("input", { type: "checkbox", name: "directed" }),
              "One way only (otherwise neither can draw the other)",
            ),
            h("div", { class: "row" }, h("button", {}, "Add rule")),
          )
        : null;
    const rules = g.rules.length
      ? h(
          "ul",
          { class: "list" },
          g.rules.map((r) =>
            h(
              "li",
              {},
              h(
                "span",
                {},
                r.directed
                  ? `${r.aName} cannot draw ${r.bName}`
                  : `${r.aName} and ${r.bName} cannot draw each other`,
              ),
              open
                ? h(
                    "button",
                    {
                      class: "quiet",
                      type: "button",
                      onclick: () =>
                        attempt(async () => {
                          await api("DELETE", `/groups/${id}/rules/${r.id}`);
                          reload();
                        }),
                    },
                    "Remove",
                  )
                : null,
            ),
          ),
        )
      : h(
          "p",
          { class: "muted" },
          "No rules yet. Use rules for couples, housemates or people who drew each other last year.",
        );
    const drawBtn = confirmButton(
      open ? "Run the draw" : "Redraw everyone",
      open ? "Confirm: draw now" : "Confirm: everyone gets a new match",
      () =>
        attempt(async () => {
          await api("POST", `/groups/${id}/draw`, { force: !open });
          flash("Draw complete. Everyone can open their match now.");
          reload();
        }),
      open ? "primary" : "",
    );
    parts.push(
      h(
        "div",
        { class: "panel" },
        h("h3", {}, "Organizer"),
        h(
          "p",
          { class: "muted" },
          "You will not be able to see who drew whom. Nobody can, including you.",
        ),
        h("h3", {}, "Rules"),
        rules,
        ruleForm,
        h(
          "div",
          { class: "row" },
          drawBtn,
          g.members.length < 3
            ? h("span", { class: "muted" }, "Needs at least 3 people.")
            : null,
        ),
      ),
    );
  }
  mount(parts);
}

async function drawScreen(id) {
  const d = await api("GET", `/groups/${id}/my-draw`);
  const reveal = h(
    "div",
    { class: "revealed", hidden: true },
    h(
      "p",
      {},
      `Budget: ${money(d.budget, d.currency)}.`,
      d.exchangeDate ? ` Exchange on ${longDate(d.exchangeDate)}.` : "",
    ),
    h("h3", {}, "Their wishlist"),
    d.recipient.wishlist.items.length
      ? h(
          "ul",
          {},
          d.recipient.wishlist.items.map((i) => h("li", {}, i)),
        )
      : h(
          "p",
          { class: "muted" },
          "They have not added any ideas yet. Check back later.",
        ),
    d.recipient.wishlist.note
      ? h("p", {}, `Please avoid: ${d.recipient.wishlist.note}`)
      : null,
  );
  const env = h(
    "button",
    {
      class: "envelope",
      type: "button",
      "aria-expanded": "false",
      onclick: () => {
        const nowOpen = !env.classList.contains("open");
        env.classList.toggle("open", nowOpen);
        env.setAttribute("aria-expanded", String(nowOpen));
        reveal.hidden = !nowOpen;
      },
    },
    h("span", { class: "body" }),
    h(
      "span",
      { class: "tag" },
      h("span", { class: "to" }, "You are buying for"),
      h("span", { class: "name" }, d.recipient.displayName),
    ),
    h("span", { class: "flap" }),
    h("span", { class: "seal", "aria-hidden": "true" }, "S"),
    h("span", { class: "hint" }, "Tap to open. Check nobody is looking."),
  );
  mount(
    h("p", {}, h("a", { href: `#/g/${id}` }, "Back to the exchange")),
    h("h1", {}, "Your draw"),
    d.notice ? h("p", { class: "banner warn" }, d.notice) : null,
    h("p", { class: "lede" }, "Keep this to yourself until the exchange."),
    env,
    reveal,
  );
}

/* ---------- router ---------- */
async function route() {
  renderNav();
  if (!loadSession()) return authScreen();
  const path = location.hash.replace(/^#/, "") || "/";
  await attempt(async () => {
    let m;
    if (path === "/") return await homeScreen();
    if (path === "/new") return newGroupScreen();
    if ((m = path.match(/^\/join(?:\/([\w-]+))?$/)))
      return joinScreen(m[1] ?? "");
    if ((m = path.match(/^\/g\/([\w-]+)\/draw$/)))
      return await drawScreen(m[1]);
    if ((m = path.match(/^\/g\/([\w-]+)$/))) return await groupScreen(m[1]);
    location.hash = "#/";
  });
}
window.addEventListener("hashchange", route);
route();
