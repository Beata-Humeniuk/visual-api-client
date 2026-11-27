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

- Do **not** include real tokens, passwords, SAML assertions, production URLs or
  production data in issues or reports.
- Reproduce the problem with a synthetic specification and a local test server.

## Scope notes

Visual API Client sends HTTP requests to the URLs you enter or that the loaded
specification names, and downloads specifications (and the documents they
reference) from the locations you give it. That is its purpose, so requests to
those addresses are not vulnerabilities in themselves.

- Requests are made by the extension host, never by the webview; the webview's
  Content Security Policy forbids all network access.
- Tokens, passwords and SAML assertions are kept in memory while the panel is
  open. They are not written to disk, settings or extension storage. The only
  thing stored is the list of recently opened specification locations, which
  can be turned off with `visualApiClient.recentSpecifications: 0`.
- `Authorization` and `Cookie` headers are dropped when a redirect leads to a
  different origin.
- XML documents with a DTD are refused, so no external entity is ever resolved.
- TLS certificates are verified unless you turn on
  `visualApiClient.allowInsecureTls`.

Reports that credentials leave the machine for a host the user did not
address, that secrets are persisted, or that loaded documents can run code in
the webview or the extension host, are in scope and welcome.
