import Head from 'next/head';
import Link from 'next/link';
import Layout from '@/components/Layout';
import { SITE_NAME } from '@/lib/site';
import styles from '@/styles/Feed.module.css';

// What a thread or user page removed on request shows (served with HTTP 410)
export default function RemovedNotice({ what = 'page' }) {
  return (
    <Layout>
      <Head>
        <title>{`Removed on request - ${SITE_NAME}`}</title>
        <meta name="robots" content="noindex" />
      </Head>
      <div className={styles.message}>
        <p className={styles.emptyTitle}>This {what} has been removed</p>
        <p>It was taken off {SITE_NAME} at the request of the person it concerns.</p>
        <p>
          <Link href="/removals">How removal requests work</Link>
        </p>
        <Link href="/" className={styles.retry} style={{ display: 'inline-flex', alignItems: 'center' }}>
          Go home
        </Link>
      </div>
    </Layout>
  );
}
