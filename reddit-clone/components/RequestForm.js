import { useEffect, useRef, useState } from 'react';
import { track } from '@/lib/analytics';
import { LIMITS, RELATIONS, parseRequest } from '@/lib/siteRequests';
import styles from '@/styles/Removals.module.css';

const TURNSTILE_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

// Cloudflare's script, added once and only on this page
let turnstile = null;
function loadTurnstile() {
  turnstile ||= new Promise((resolve, reject) => {
    if (window.turnstile) {
      resolve(window.turnstile);
      return;
    }
    const script = document.createElement('script');
    script.src = TURNSTILE_SRC;
    script.async = true;
    script.onload = () => resolve(window.turnstile);
    script.onerror = () => {
      turnstile = null;
      script.remove();
      reject(new Error('blocked'));
    };
    document.head.appendChild(script);
  });
  return turnstile;
}

const EMPTY = { kind: 'removal', pages: '', relation: '', details: '', email: '' };

function Field({ id, label, hint, error, children }) {
  return (
    <div className={styles.field}>
      <label htmlFor={id}>{label}</label>
      {hint && (
        <p id={`${id}-hint`} className={styles.hint}>
          {hint}
        </p>
      )}
      {children}
      {error && (
        <p id={`${id}-error`} className={styles.error}>
          {error}
        </p>
      )}
    </div>
  );
}

// Sends a removal or data request to /api/Requests
export default function RequestForm({ siteKey }) {
  const [values, setValues] = useState(EMPTY);
  const [problem, setProblem] = useState(null); // { field, error }
  const [sending, setSending] = useState(false);
  const [sentRef, setSentRef] = useState(null);
  const [token, setToken] = useState('');
  const widget = useRef(null);
  const widgetId = useRef(null);
  const form = useRef(null);
  const done = useRef(null);

  useEffect(() => {
    if (sentRef) return undefined;
    let gone = false;
    loadTurnstile()
      .then((api) => {
        if (gone || !widget.current) return;
        widgetId.current = api.render(widget.current, {
          sitekey: siteKey,
          theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
          callback: setToken,
          'expired-callback': () => setToken(''),
          'error-callback': () => setToken(''),
        });
      })
      .catch(() => {
        if (!gone) setProblem({ field: 'token', error: 'The spam check could not load. Please turn off any blocker for this page, or try another browser.' });
      });
    return () => {
      gone = true;
      if (widgetId.current !== null) window.turnstile?.remove(widgetId.current);
      widgetId.current = null;
    };
  }, [siteKey, sentRef]);

  useEffect(() => {
    if (sentRef) done.current?.focus();
  }, [sentRef]);

  const show = (next) => {
    setProblem(next);
    form.current?.elements.namedItem(next.field)?.focus?.();
  };

  const submit = async (event) => {
    event.preventDefault();
    if (sending) return;
    const checked = parseRequest(values);
    if (checked.error) return show(checked);
    if (!token) return show({ field: 'token', error: 'Please wait for the spam check to finish, then send again.' });

    setProblem(null);
    setSending(true);
    try {
      const response = await fetch('/api/Requests', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...checked.request, token }),
      });
      const result = await response.json();
      if (response.ok) {
        // Only that one came in and which kind: nothing about the request
        track('site-request', { kind: checked.request.kind });
        setSentRef(result.ref);
      } else {
        show({ field: result.field, error: result.error });
      }
    } catch {
      show({ error: 'Your request could not be sent. Please try again in a few minutes.' });
    } finally {
      setSending(false);
      // A token works once
      setToken('');
      if (widgetId.current !== null) window.turnstile?.reset(widgetId.current);
    }
  };

  if (sentRef) {
    return (
      <div className={styles.sent} role="status" tabIndex={-1} ref={done}>
        <p>
          <strong>Request {sentRef} received.</strong> We&apos;ll reply to {values.email}, usually within a few days.
        </p>
        <button
          type="button"
          className={styles.button}
          onClick={() => {
            setValues({ ...EMPTY, email: values.email });
            setSentRef(null);
          }}
        >
          Send another request
        </button>
      </div>
    );
  }

  const errorFor = (field) => (problem?.field === field ? problem.error : null);
  const input = (field, hinted) => ({
    id: `request-${field}`,
    name: field,
    value: values[field],
    onChange: (event) => setValues({ ...values, [field]: event.target.value }),
    'aria-invalid': errorFor(field) ? true : undefined,
    'aria-describedby':
      [hinted && `request-${field}-hint`, errorFor(field) && `request-${field}-error`].filter(Boolean).join(' ') ||
      undefined,
  });
  const removal = values.kind === 'removal';
  const general = problem && !['pages', 'relation', 'details', 'email'].includes(problem.field) ? problem.error : null;

  return (
    <form ref={form} className={styles.form} onSubmit={submit} noValidate>
      <fieldset className={styles.kinds}>
        <legend>What is it about?</legend>
        {[
          ['removal', 'Removing something'],
          ['data', 'Data or research'],
        ].map(([kind, label]) => (
          <label key={kind}>
            <input
              type="radio"
              name="kind"
              value={kind}
              checked={values.kind === kind}
              onChange={() => {
                setValues({ ...values, kind });
                setProblem(null);
              }}
            />
            {label}
          </label>
        ))}
      </fieldset>

      {removal && (
        <>
          <Field
            id="request-pages"
            label="Links or usernames"
            hint="One per line, for example https://redditrebuilt.com/User/ExampleName or u/ExampleName. A username covers all of its posts and comments. For a single comment, copy the link from its Share button."
            error={errorFor('pages')}
          >
            <textarea {...input('pages', true)} rows={4} spellCheck={false} autoCapitalize="none" />
          </Field>
          <Field id="request-relation" label="Why should it be removed?" error={errorFor('relation')}>
            <select {...input('relation')}>
              <option value="">Choose one</option>
              {Object.entries(RELATIONS).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
        </>
      )}
      <Field
        id="request-details"
        label={removal ? 'Anything else we should know' : 'What do you need, and what is it for?'}
        hint={removal ? 'Optional unless you chose “Something else”.' : 'For example the communities and dates.'}
        error={errorFor('details')}
      >
        <textarea {...input('details', true)} rows={removal ? 3 : 5} maxLength={LIMITS.details} />
      </Field>
      <Field
        id="request-email"
        label="Your email"
        hint="Only used to answer your request."
        error={errorFor('email')}
      >
        <input {...input('email', true)} type="email" autoComplete="email" maxLength={LIMITS.email} />
      </Field>

      <div ref={widget} className={styles.turnstile} />
      {general && (
        <p className={styles.error} role="alert">
          {general}
        </p>
      )}
      <button type="submit" className={`${styles.button} ${styles.primary}`} disabled={sending}>
        {sending ? 'Sending…' : 'Send request'}
      </button>
    </form>
  );
}
