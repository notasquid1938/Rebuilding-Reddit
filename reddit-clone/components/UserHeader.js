import Link from 'next/link';
import UserAvatar from './UserAvatar';
import styles from '@/styles/Profile.module.css';

// A user page's name, avatar and Posts / Comments tabs
const UserHeader = ({ name, tab }) => (
  <>
    <div className={styles.userHeader}>
      <UserAvatar name={name} size={72} />
      <div className={styles.headerText}>
        <h1 className={styles.headerTitle}>{name}</h1>
        <p className={styles.headerSub}>u/{name}</p>
      </div>
    </div>

    <nav className={styles.tabs} aria-label="Profile sections">
      {[
        ['posts', 'Posts', `/User/${name}`],
        ['comments', 'Comments', `/User/${name}/comments`],
      ].map(([key, label, href]) => (
        <Link
          key={key}
          href={href}
          className={`${styles.tab} ${tab === key ? styles.tabActive : ''}`}
          aria-current={tab === key ? 'page' : undefined}
        >
          {label}
        </Link>
      ))}
    </nav>
  </>
);

export default UserHeader;
