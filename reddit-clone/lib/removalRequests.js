// Where and how to ask for something to be taken off the site, or for data
export const REMOVALS_EMAIL = 'startforce3834@proton.me';
export const REMOVAL_SUBJECT = 'Removal request';
export const DATA_SUBJECT = 'Data request';

export const REMOVAL_TEMPLATE = `Pages to remove (one link per line):
https://redditrebuilt.com/Thread/abc123
https://redditrebuilt.com/Thread/abc123#t1_def456
https://redditrebuilt.com/User/ExampleName

Why: (for example: it's my own account / it names me / it shares my personal information / it's my copyrighted work)

How it relates to you: (for example: I posted it as u/ExampleName / I'm the person named)
`;

export const removalMailto = () =>
  `mailto:${REMOVALS_EMAIL}?subject=${encodeURIComponent(REMOVAL_SUBJECT)}&body=${encodeURIComponent(REMOVAL_TEMPLATE)}`;

export const dataMailto = () => `mailto:${REMOVALS_EMAIL}?subject=${encodeURIComponent(DATA_SUBJECT)}`;
