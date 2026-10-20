// Deliberately omit cookie names and values: authentication debugging needs metadata only.
export function cookieMetadata(cookies) {
  return cookies.map(
    ({ domain, path, httpOnly, secure, sameSite, expires }) => ({
      domain,
      path,
      httpOnly,
      secure,
      sameSite,
      expires,
    }),
  );
}
