import Head from 'next/head';
import { useRouter } from 'next/router';
import Layout from '@/components/Layout';
import UserHeader from '@/components/UserHeader';
import UserComments from '@/components/UserComments';
import { UserCard, SidebarFooter } from '@/components/Sidebar';
import RemovedNotice from '@/components/RemovedNotice';
import { SITE_NAME } from '@/lib/site';
import styles from '@/styles/Profile.module.css';

const AUTHOR_RE = /^[A-Za-z0-9_-]{1,64}$/;

// The list loads in the browser (/api/UserComments); the server only answers
// for removed users. Kept out of search results: each page reads the archive
// disk, and the comments are already indexed on their threads.
export async function getServerSideProps({ params, res }) {
  const { getRemovals, isUserRemoved } = await import('@/lib/removals');
  if (isUserRemoved(await getRemovals(), params.name)) {
    res.statusCode = 410;
    res.setHeader('Cache-Control', 'public, max-age=3600');
    return { props: { removed: true } };
  }
  res.setHeader('Cache-Control', 'public, s-maxage=3600');
  return { props: {} };
}

function UserCommentsPage({ removed }) {
  const router = useRouter();
  if (removed) return <RemovedNotice what="user page" />;
  const { name } = router.query;
  const valid = typeof name === 'string' && AUTHOR_RE.test(name);

  return (
    <Layout sidebar={valid && <><UserCard name={name} /><SidebarFooter /></>}>
      <Head>
        <title>{name ? `Comments by u/${name} - ${SITE_NAME}` : SITE_NAME}</title>
        <meta name="robots" content="noindex" />
      </Head>
      {!valid ? (
        <p className={styles.notice}>That isn&apos;t a valid Reddit username.</p>
      ) : (
        <>
          <UserHeader name={name} tab="comments" />
          <UserComments key={name} name={name} />
        </>
      )}
    </Layout>
  );
}

export default UserCommentsPage;
