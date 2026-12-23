import { useState } from 'react';
import Head from 'next/head';
import Layout from '@/components/Layout';
import { SidebarFooter } from '@/components/Sidebar';
import { SITE_NAME, SITE_URL } from '@/lib/site';
import {
  DATA_SUBJECT,
  REMOVALS_EMAIL,
  REMOVAL_SUBJECT,
  REMOVAL_TEMPLATE,
  dataMailto,
  removalMailto,
} from '@/lib/removalRequests';
import feedStyles from '@/styles/Feed.module.css';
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

export default function RemovalsPage() {
  return (
    <Layout sidebar={<SidebarFooter />}>
      <Head>
        <title>{`Removal requests - ${SITE_NAME}`}</title>
        <meta
          name="description"
          content={`How to ask for a post, comment or user page to be removed from ${SITE_NAME}, or for data for research.`}
        />
        <link rel="canonical" href={`${SITE_URL}/removals`} />
      </Head>

      <h1 className={feedStyles.pageTitle}>Removal requests</h1>
      <div className={styles.page}>
        <p>
          {SITE_NAME} is an archive of public Reddit posts and comments. If something here is about you, such as a post
          or comment you wrote, your user page, content that names you or shares your personal information, or your
          copyrighted work, you can ask for it to be removed.
        </p>
        <p>
          You can also get in touch about <a href="#data-requests">data requests and research</a>.
        </p>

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

        <h2>What happens next</h2>
        <ul>
          <li>Every request is read and answered, usually within a few days.</li>
          <li>
            Removed threads and user pages show a &ldquo;removed&rdquo; notice instead of their content, and tell search
            engines the page is gone so it drops out of their results. A removed comment stays in its thread as
            &ldquo;{'[removed on request]'}&rdquo; without its author or text, so replies to it still make sense.
          </li>
          <li>Removing a user page also removes that account&apos;s posts and comments everywhere on the site.</li>
          <li>
            This covers {SITE_NAME} only. It doesn&apos;t change anything on Reddit itself, which you can contact
            separately.
          </li>
        </ul>

        <h2 id="data-requests">Data requests and research</h2>
        <p>
          The same address is open for data requests and other research inquiries. If you need posts or comments from the
          archive, please ask for them instead of scraping the site. Email{' '}
          <a href={dataMailto()}>{REMOVALS_EMAIL}</a> with the subject &ldquo;{DATA_SUBJECT}&rdquo; and say which
          communities and dates you need, and what the data is for.
        </p>
      </div>
    </Layout>
  );
}
