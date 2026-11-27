# Changelog

All notable, user-visible changes to Visual API Client are documented in this
file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project uses [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-11-27

### Added

- Load an OpenAPI 3.x / Swagger 2.0 (JSON or YAML) or WSDL 1.1 specification
  from a URL, a file, the active editor or pasted text. External `$ref`s, WSDL
  imports and XSD imports / includes are followed.
- A form for every operation: labels come from the field descriptions, with
  the field name in small grey text underneath. Objects become collapsible
  sections, lists get **+** and a bin icon, maps get key / value rows, and
  `oneOf` / `anyOf` get a variant selector.
- Enum values show their description next to the drop-down (from
  `x-enum-descriptions`, `x-enumDescriptions`, `x-ms-enum`, `oneOf` + `const`,
  or `xs:enumeration` documentation in XSD).
- Authorization: Bearer token, Basic, API key, SAML assertion (WS-Security
  header, `Authorization` header or a custom header) and WS-Security
  UsernameToken; plus any extra headers.
- Requests are sent over HTTP(S) by the extension: JSON, XML,
  form-urlencoded, multipart with files, raw files, and SOAP 1.1 / 1.2
  envelopes with the right `SOAPAction` / `action`.
- Readable response view: every value with its label from the spec, enum
  descriptions, nested sections and numbered list items; SOAP faults are shown
  separately. Raw body, response headers and the request that was sent are a
  tab away.
- Fill a form from JSON or XML (a body, a whole SOAP envelope, or a saved
  form), save a form as JSON, copy a request as cURL.
- A switch to collapse or expand every section at once.
