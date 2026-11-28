# Security Policy

## Supported versions

Only the latest published version of Visual API Client receives security fixes.

## Reporting a vulnerability

Please use GitHub's private vulnerability reporting for this repository
(Security → Report a vulnerability). Do not disclose vulnerability details in a
public issue. If private reporting is unavailable, open a public issue
requesting a private reporting channel without including technical or sensitive
details.

When reporting:

- Do not include real tokens, passwords, SAML assertions, production URLs or
  production data in issues or reports.
- Reproduce the problem with a synthetic specification and a local test server.

## Scope notes

Visual API Client is designed to send HTTP(S) requests to API endpoints and
retrieve specifications and their referenced documents. Requests to these
locations are expected behavior, but unintended access or credential disclosure
may constitute a vulnerability.

### Security controls

- Network requests are made by the extension host rather than the webview.
  The webview uses a Content Security Policy intended to prevent direct network
  access.
- Credentials entered in dedicated authentication controls are intended to remain
  in memory while the panel is open, rather than being persisted by the extension.
- Recent specification locations are remembered by default. Disable this feature
  with `visualApiClient.recentSpecifications: 0`.
- `Authorization` and `Cookie` headers are dropped on cross-origin redirects.
- XML documents containing a DTD are rejected to prevent external entity
  resolution through DTDs.
- TLS certificate verification is enabled by default. Disabling it with
  `visualApiClient.allowInsecureTls` is intended only for trusted test servers.

### Safe usage

- Load specifications and external references only from trusted sources.
- Review the target endpoint before sending credentials or sensitive data.
- Do not embed secrets in specification URLs, which may appear in recent history.
- Treat saved forms, copied cURL commands, request previews, response bodies and
  headers as potentially sensitive. User-initiated exports may persist data.
- Avoid disabling TLS verification in production. Disable redirects when they
  are not required for your tests.

### In-scope vulnerabilities

Reports are welcome for issues such as:

- Credentials being forwarded to unintended origins, including through
  redirects or external specification references.
- Unintended persistence or disclosure of secrets.
- Unintended network or local file access triggered by a loaded specification.
- XML external entity resolution or unsafe XML processing.
- Execution of untrusted content or code in the webview or extension host.
- Bypasses of TLS verification when it is enabled.
