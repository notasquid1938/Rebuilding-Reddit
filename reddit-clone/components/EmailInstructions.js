import { useState } from 'react';
import { REMOVALS_EMAIL, REMOVAL_SUBJECT, REMOVAL_TEMPLATE, removalMailto } from '@/lib/removalRequests';
import styles from '@/styles/Removals.module.css';

function CopyButton({ text }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  return (
    <button type="button" className={styles.button} onClick={copy}>
      {copied ? 'Copied' : 'Copy template'}
    </button>
  );
}

// How to ask for a removal on a site without the request form (no Turnstile keys)
export default function EmailInstructions() {
  return (
    <>
      <h2>How to ask</h2>
      <p>
        Email <a href={removalMailto()}>{REMOVALS_EMAIL}</a> with the subject &ldquo;{REMOVAL_SUBJECT}&rdquo; and:
      </p>
      <ol>
        <li>
          <strong>A link to each page.</strong> Use the address of the thread or user page. For a single comment, use
          the comment&apos;s Share button, which gives a link ending in <code>#t1_</code> and the comment&apos;s id.
        </li>
        <li>
          <strong>Why it should be removed</strong>, for example your own account, content that names you, personal
          information, or copyright.
        </li>
        <li>
          <strong>How it relates to you</strong>, for example the username you posted under.
        </li>
      </ol>
      <p>For many pages, attach a text or CSV file with one link per line instead of listing them in the email.</p>

      <h2>Email format</h2>
      <p>
        <strong>Subject:</strong> {REMOVAL_SUBJECT}
      </p>
      <pre className={styles.template}>{REMOVAL_TEMPLATE}</pre>
      <div className={styles.actions}>
        <a className={styles.button} href={removalMailto()}>
          Open in your email app
        </a>
        <CopyButton text={REMOVAL_TEMPLATE} />
      </div>
    </>
  );
}
