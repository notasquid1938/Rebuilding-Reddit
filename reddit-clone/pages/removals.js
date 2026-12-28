import Head from 'next/head';
import EmailInstructions from '@/components/EmailInstructions';
import Layout from '@/components/Layout';
import RequestForm from '@/components/RequestForm';
import { SidebarFooter } from '@/components/Sidebar';
import { SITE_NAME, SITE_URL } from '@/lib/site';
import { DATA_SUBJECT, REMOVALS_EMAIL, dataMailto } from '@/lib/removalRequests';
import { turnstileSiteKey } from '@/lib/requestServices';
import feedStyles from '@/styles/Feed.module.css';
import styles from '@/styles/Removals.module.css';

// The keys are only known when the site runs, not when it's built
export function getServerSideProps() {
  return { props: { siteKey: turnstileSiteKey() } };
}

export default function RemovalsPage({ siteKey }) {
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

        {siteKey ? (
          <>
            <h2 id="send">Send a request</h2>
            <RequestForm siteKey={siteKey} />
          </>
        ) : (
          <EmailInstructions />
        )}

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
          Data requests and other research inquiries are welcome.{' '}
          {siteKey ? (
            <>
              Choose &ldquo;Data or research&rdquo; in the <a href="#send">form</a>
            </>
          ) : (
            <>
              Email <a href={dataMailto()}>{REMOVALS_EMAIL}</a> with the subject &ldquo;{DATA_SUBJECT}&rdquo;
            </>
          )}{' '}
          and say which communities and dates you need, and what the data is for.
        </p>
        <p>Scraping the site is fine too, as long as you do it at a reasonable speed.</p>
      </div>
    </Layout>
  );
}
