import { type ReactNode, useEffect, useRef, useState } from "react";
import { CopyButton } from "../components/common.tsx";
import { SiteLayout } from "../components/SiteLayout.tsx";
import {
  API_ERRORS,
  API_GROUPS,
  type ApiAccess,
  type ApiEndpoint,
  type ApiField,
  curlExample,
  EXAMPLE_ORIGIN,
} from "../../server/v1/reference.ts";
import { Link } from "../lib/router.tsx";
import { serverOrigin } from "../lib/settings-api.ts";
import { useStoredState } from "../lib/storage.ts";
import "../docs.css";

type Language = "curl" | "ts";
const LANGUAGES: [Language, string][] = [
  ["curl", "curl"],
  ["ts", "TypeScript"],
];

const ACCESS: Record<ApiAccess, { label: string; hint: string } | null> = {
  any: null,
  personal: { label: "Personal token", hint: "Scoped tokens get 403 NOT_ALLOWED" },
  scoped: { label: "Scoped token", hint: "Personal tokens get 403 NOT_ALLOWED" },
  optional: { label: "Token optional", hint: "Without a token, it pairs your app" },
  session: {
    label: "Session's token",
    hint: "The API token that created the session, or a pairing's poll token",
  },
};

const NAV = [
  {
    id: "introduction",
    title: "Getting started",
    items: [
      { id: "authentication", title: "Authentication", method: null },
      { id: "pairing", title: "Pair an app", method: null },
      { id: "errors", title: "Errors", method: null },
    ],
  },
  ...API_GROUPS.map((group) => ({
    id: group.id,
    title: group.title,
    items: group.endpoints.map(({ id, title, method }) => ({ id, title, method })),
  })),
];
const SECTION_IDS = NAV.flatMap((group) => [group.id, ...group.items.map((item) => item.id)]);

/** Examples name this server, so they can be pasted as they are. */
const here = (text: string) => text.replaceAll(EXAMPLE_ORIGIN, serverOrigin());

/** Text with `code` and [links](#anchor). */
function Prose({ text }: { text: string }) {
  return text.split(/(`[^`]+`|\[[^\]]+\]\(#[^)]+\))/).map((part, index) => {
    if (part.startsWith("`")) return <code key={index}>{part.slice(1, -1)}</code>;
    const link = /^\[([^\]]+)\]\((#[^)]+)\)$/.exec(part);
    return link ? (
      <a key={index} href={link[2]}>
        {link[1]}
      </a>
    ) : (
      part
    );
  });
}

const TOKENS =
  /(?<comment>(?<=^|\s)\/\/.*$)|(?<key>"[^"\n]*"(?=:))|(?<string>"[^"\\\n]*(?:\\.[^"\\\n]*)*")|(?<keyword>\b(?:import|from|const|await|if|new)\b)|(?<literal>\b(?:true|false|null|\d+(?:\.\d+)?)\b)/gm;

/** Enough highlighting for the short JSON, shell and TypeScript examples here. */
function highlight(code: string): ReactNode[] {
  const out: ReactNode[] = [];
  let end = 0;
  for (const match of code.matchAll(TOKENS)) {
    const kind = Object.entries(match.groups!).find(([, text]) => text !== undefined)![0];
    out.push(
      code.slice(end, match.index),
      <span key={match.index} className={`tok-${kind}`}>
        {match[0]}
      </span>,
    );
    end = match.index + match[0].length;
  }
  out.push(code.slice(end));
  return out;
}

function CodeBlock({ title, code, label }: { title: ReactNode; code: string; label: string }) {
  return (
    <figure className="docs-code">
      <figcaption>
        {title}
        <CopyButton text={code} />
      </figcaption>
      <pre tabIndex={0} aria-label={label}>
        {highlight(code)}
      </pre>
    </figure>
  );
}

function LanguagePicker({
  value,
  onChange,
}: {
  value: Language;
  onChange: (language: Language) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label="Example language">
      {LANGUAGES.map(([language, label]) => (
        <button
          key={language}
          type="button"
          className={value === language ? "active" : undefined}
          aria-pressed={value === language}
          onClick={() => onChange(language)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function Fields({ title, fields }: { title: string; fields: ApiField[] | undefined }) {
  if (!fields?.length) return null;
  return (
    <div className="docs-fields">
      <h4>{title}</h4>
      <dl>
        {fields.map((field) => (
          <div key={field.name}>
            <dt>
              <code>{field.name}</code>
              <span className="docs-type">{field.type}</span>
              {field.required && <span className="docs-required">required</span>}
            </dt>
            <dd>
              <Prose text={field.text} />
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Method({ method }: { method: string }) {
  return <span className={`docs-method method-${method.toLowerCase()}`}>{method}</span>;
}

function Endpoint({
  endpoint,
  language,
  onLanguage,
}: {
  endpoint: ApiEndpoint;
  language: Language;
  onLanguage: (language: Language) => void;
}) {
  const { id, method, path, title, text, example } = endpoint;
  const access = ACCESS[endpoint.access];
  return (
    <article className="docs-endpoint" id={id} aria-labelledby={`${id}-title`}>
      <div className="docs-copy">
        <h3 id={`${id}-title`}>
          <a href={`#${id}`}>{title}</a>
        </h3>
        <p className="docs-route">
          <Method method={method} />
          <code>{path}</code>
          {access && (
            <span className="docs-access" title={access.hint}>
              {access.label}
            </span>
          )}
        </p>
        {text.map((paragraph) => (
          <p key={paragraph}>
            <Prose text={paragraph} />
          </p>
        ))}
        <Fields title="Path" fields={endpoint.pathParams} />
        <Fields title="Query" fields={endpoint.query} />
        <Fields title="Body" fields={endpoint.body} />
        <Fields title="Response" fields={endpoint.returns} />
        {endpoint.errors && (
          <div className="docs-fields">
            <h4>Errors</h4>
            <p className="docs-errors">
              {endpoint.errors.map((code) => (
                <a key={code} href="#errors" title={API_ERRORS[code].text.replaceAll("`", "")}>
                  <code>{code}</code>
                </a>
              ))}
            </p>
          </div>
        )}
      </div>
      <div className="docs-examples">
        <CodeBlock
          title={<LanguagePicker value={language} onChange={onLanguage} />}
          label={`${title}: request`}
          code={here(language === "curl" ? curlExample(endpoint) : example.ts)}
        />
        <CodeBlock
          title={<span>Response · {example.status ?? 200}</span>}
          label={`${title}: response`}
          code={here(JSON.stringify(example.response, null, 2))}
        />
      </div>
    </article>
  );
}

function NavList({ active, onPick }: { active: string; onPick?: () => void }) {
  return NAV.map((group) => (
    <div className="docs-nav-group" key={group.id}>
      <a
        href={`#${group.id}`}
        className="docs-nav-title"
        aria-current={active === group.id ? "location" : undefined}
        onClick={onPick}
      >
        {group.title}
      </a>
      <ul>
        {group.items.map((item) => (
          <li key={item.id}>
            <a
              href={`#${item.id}`}
              aria-current={active === item.id ? "location" : undefined}
              onClick={onPick}
            >
              <span>{item.title}</span>
              {item.method && <Method method={item.method} />}
            </a>
          </li>
        ))}
      </ul>
    </div>
  ));
}

/** The section being read: the last one whose top has passed under the header. */
function useActiveSection(): string {
  const [active, setActive] = useState("introduction");
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      let current = "introduction";
      for (const id of SECTION_IDS) {
        const top = document.getElementById(id)?.getBoundingClientRect().top;
        if (top !== undefined && top <= 120) current = id;
      }
      // The last sections are too short to reach the header.
      const { scrollHeight } = document.documentElement;
      if (window.scrollY > 0 && window.innerHeight + window.scrollY >= scrollHeight - 2) {
        current = SECTION_IDS.at(-1)!;
      }
      setActive(current);
    };
    const onScroll = () => {
      frame ||= requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, []);
  return active;
}

const CLIENT_SETUP = `import { createWeaverClient } from "@scrapeloom/client";

const weaver = createWeaverClient({
  url: "${EXAMPLE_ORIGIN}",
  token: process.env.SCRAPE_WEAVER_TOKEN!,
});

const me = await weaver.me();`;

const CURL_SETUP = `export SCRAPE_WEAVER_TOKEN="swk_…"

curl "${EXAMPLE_ORIGIN}/api/v1/me" \\
  -H "Authorization: Bearer $SCRAPE_WEAVER_TOKEN"`;

const ERROR_EXAMPLE = JSON.stringify(
  {
    error: {
      code: "BAD_REQUEST",
      message: "The request is invalid",
      issues: [{ path: "label", message: "…" }],
    },
  },
  null,
  2,
);

/** `/docs/api`: the public API's reference. Readable without signing in. */
export function ApiDocs() {
  const [language, setLanguage] = useStoredState<Language>("scrape-weaver:docs-language", "curl");
  const active = useActiveSection();
  const sidebar = useRef<HTMLElement>(null);
  const menu = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    const before = document.title;
    document.title = "API reference · Scrape Weaver";
    // This page loads after the browser looked for the address's #section.
    const id = window.location.hash.slice(1);
    if (SECTION_IDS.includes(id)) document.getElementById(id)?.scrollIntoView();
    return () => {
      document.title = before;
    };
  }, []);

  // Keep the current section visible in the sidebar, without moving the page.
  useEffect(() => {
    const nav = sidebar.current;
    const link = nav?.querySelector<HTMLElement>('[aria-current="location"]');
    if (!nav || !link) return;
    const box = nav.getBoundingClientRect();
    const at = link.getBoundingClientRect();
    if (at.top < box.top + 40) nav.scrollTop -= box.top + 40 - at.top;
    else if (at.bottom > box.bottom - 40) nav.scrollTop += at.bottom - box.bottom + 40;
  }, [active]);

  return (
    <SiteLayout>
      <div className="docs">
        <nav className="docs-sidebar" aria-label="API reference" ref={sidebar}>
          <NavList active={active} />
        </nav>
        <details className="docs-menu" ref={menu}>
          <summary>On this page</summary>
          <nav aria-label="API reference">
            <NavList active={active} onPick={() => menu.current?.removeAttribute("open")} />
          </nav>
        </details>

        <div className="docs-content">
          <section className="docs-group" id="introduction">
            <div className="docs-endpoint">
              <div className="docs-copy">
                <h1>API reference</h1>
                <p className="docs-lede">
                  Run your saved scrapers and site capabilities, and make requests as your connected
                  accounts, from your own code.
                </p>
                <p>Every endpoint is under this base URL, and takes and returns JSON:</p>
                <p className="docs-base">
                  <code>{serverOrigin()}/api/v1</code>
                  <CopyButton text={`${serverOrigin()}/api/v1`} />
                </p>
                <p>
                  From TypeScript, <code>@scrapeloom/client</code> has a typed method for every
                  endpoint. The TypeScript examples use the <code>weaver</code> client made here.
                </p>
                <p>
                  For other languages and API tools, import the{" "}
                  <a href="/api/v1/openapi.json" target="_blank" rel="noreferrer">
                    OpenAPI 3.1 document ↗
                  </a>
                  :
                </p>
                <p className="docs-base">
                  <code>{serverOrigin()}/api/v1/openapi.json</code>
                  <CopyButton text={`${serverOrigin()}/api/v1/openapi.json`} />
                </p>
              </div>
              <div className="docs-examples">
                <CodeBlock
                  title={<LanguagePicker value={language} onChange={setLanguage} />}
                  label="First request"
                  code={here(language === "curl" ? CURL_SETUP : CLIENT_SETUP)}
                />
              </div>
            </div>

            <div className="docs-section" id="authentication">
              <h2>Authentication</h2>
              <p>
                Send an API token with every request, as <code>Authorization: Bearer swk_…</code>.
                There are two kinds:
              </p>
              <ul>
                <li>
                  <strong>Personal tokens</strong> act as you, with everything you can reach. Make
                  one under <Link to="/app/settings/tokens">Settings › API tokens</Link> for your
                  own scripts.
                </li>
                <li>
                  <strong>Scoped tokens</strong> belong to an app you paired. They use only the
                  connections you granted, up to a <code>maxEffect</code> of <code>read</code>,{" "}
                  <code>write</code> or <code>destructive</code>. Manage them under{" "}
                  <Link to="/app/settings/connected-apps">Settings › Connected apps</Link>.
                </li>
              </ul>
              <p>
                Endpoints take either kind unless they're labelled otherwise. Tokens are secrets:
                call the API from a server or a script, not from a web page.
              </p>
            </div>

            <div className="docs-section" id="pairing">
              <h2>Pair an app</h2>
              <p>If other people will use your app, don't ask them for a personal token. Pair:</p>
              <ol>
                <li>
                  <a href="#create-connect-session">Create a connect session</a> without a token.
                </li>
                <li>
                  Send the person to its <code>url</code>, and show them its <code>code</code>. They
                  sign in here and choose what your app may use.
                </li>
                <li>
                  <a href="#get-connect-session">Poll the session</a> with its{" "}
                  <code>pollToken</code>. Once it's <code>completed</code>, the answer carries your
                  scoped <code>token</code>, one time only.
                </li>
              </ol>
            </div>

            <div className="docs-section" id="errors">
              <h2>Errors</h2>
              <p>
                A failed request answers with a 4xx or 5xx status and an <code>error</code>. Rely on
                its <code>code</code>, which is stable; <code>message</code> is for people. When{" "}
                <code>retryable</code> is <code>true</code>, trying again later may work.
              </p>
              <CodeBlock title={<span>Error</span>} label="Error example" code={ERROR_EXAMPLE} />
              <div className="table-wrap">
                <table className="docs-error-table">
                  <thead>
                    <tr>
                      <th>Code</th>
                      <th>Status</th>
                      <th>Meaning</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(API_ERRORS).map(([code, error]) => (
                      <tr key={code}>
                        <td>
                          <code>{code}</code>
                        </td>
                        <td>{error.status}</td>
                        <td>
                          <Prose text={error.text} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          {API_GROUPS.map((group) => (
            <section
              key={group.id}
              className="docs-group"
              id={group.id}
              aria-labelledby={`${group.id}-title`}
            >
              <header className="docs-section">
                <h2 id={`${group.id}-title`}>{group.title}</h2>
                <p>
                  <Prose text={group.text} />
                </p>
              </header>
              {group.endpoints.map((endpoint) => (
                <Endpoint
                  key={endpoint.id}
                  endpoint={endpoint}
                  language={language}
                  onLanguage={setLanguage}
                />
              ))}
            </section>
          ))}
        </div>
      </div>
    </SiteLayout>
  );
}
