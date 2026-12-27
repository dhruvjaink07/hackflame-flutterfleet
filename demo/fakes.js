// FAKE search results. Used only by tests and demo.js, never by the real server.
// Which arguments of upload.js each fake page recommends.
export const FIXES = {
  'https://blog.example.com/quick-fix-413': ['--max-body=100mb'],
  'https://docs.example.com/acme-sdk/uploads': ['--chunked'],
};

export async function fakeFind() {
  return {
    results: [
      { url: 'https://blog.example.com/quick-fix-413', title: 'Quick fix for 413 upload error', date: '2026-10-02', trust: 0.8, why: 'Title matches the error.' },
      { url: 'https://docs.example.com/acme-sdk/uploads', title: 'Acme SDK: chunked uploads', date: '2026-11-20', trust: 0.75, why: 'Official docs for uploads.' },
    ],
  };
}
