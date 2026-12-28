# Security

## Report a problem

Do not open a public issue for a security problem. Use "Report a vulnerability" on the [Security page](https://github.com/aaron13223/crumb/security) of this repository.

Only the newest version gets security corrections.

## What Crumb does

- Each request must have a token. Only `/health` has no token.
- A `read` token cannot change data.
- The database keeps only the SHA-256 hash of a token. You can revoke a token at any time.
- The server listens on `127.0.0.1` by default. It refuses unknown `Host` and `Origin` values.
- A request body can have a maximum of 1 MB. An image upload can have a maximum of 10 MB and 50 megapixels.
- Crumb writes each image again as a new WebP file, without the location and other metadata. It does not keep the original file.
- Only the owner can read the database files, the images and the backups.
- The container has a read-only file system, no added capabilities, and a user without root access.

## What you must do

- Crumb has no TLS. If a different computer must connect, use a private network or a proxy with TLS.
- Crumb has no limit for the number of requests. Do not connect it directly to the internet.
- Backups are not encrypted. Keep them in a safe location.
