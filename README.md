# Visual API Client

A form-based API client for Visual Studio Code. Send REST and SOAP requests
without manually writing JSON or XML.

Load an OpenAPI / Swagger or WSDL specification to generate interactive
request forms directly from the API contract. Field descriptions become labels,
enums become dropdowns, and nested objects and arrays become structured form
sections. Fill in the fields, send a request, and inspect the response using
labels from the same specification.

You can also import existing JSON or XML payloads into the form, preview the
request, inspect raw responses, and copy requests as cURL.

![The Visual API Client panel with a generated form for an OpenAPI operation](media/screenshot.png)

## Features

- Specifications: OpenAPI 3.0 / 3.1 and Swagger 2.0 in JSON or YAML, and
  WSDL 1.1 with XSD (SOAP 1.1 and 1.2, document and RPC style). Load from a
  URL, a file, the active editor or pasted text. External `$ref`s, WSDL
  imports and XSD imports / includes are followed.
- Labels from descriptions: each field is labelled with its description
  from the spec, with the field name in small grey text underneath. Fields
  without a description are labelled with their name. Required fields have a
  red asterisk.
- Enums with descriptions: a drop-down of the allowed values, with the
  description of the chosen value right next to it. Read from
  `x-enum-descriptions`, `x-enumDescriptions`, `x-ms-enum`, `oneOf` + `const`
  and `xs:enumeration` documentation.
- Objects, lists and maps: every object is its own collapsible section;
  lists have a + button to add an item and a delete icon to remove one;
  free-form maps have key / value rows; `oneOf` / `anyOf` get a variant
  selector.
  Recursive types are expanded on demand.
- Collapse or expand every section with one switch.
- Authentication: Bearer token, Basic, API key (header, query or cookie),
  SAML assertion — in a WS-Security SOAP header, in the `Authorization`
  header (`SAML <base64>` or any scheme) or in a custom header — and
  WS-Security UsernameToken. Any number of extra headers.
- Base URL / endpoint defaults to the `servers` of the OpenAPI document or
  the `soap:address` of the WSDL port, and can be changed.
- Request bodies: JSON, XML, `application/x-www-form-urlencoded`,
  `multipart/form-data` with files, raw files, and SOAP envelopes with the
  right `SOAPAction` / `action`.
- Readable responses: labelled values, enum descriptions, nested sections
  and numbered list items; SOAP faults shown separately. Tabs for the raw body,
  response headers and the request that was actually sent.
- Import JSON / XML into the form: paste or open a request body, a whole
  SOAP envelope or a saved form, and the values land in the right fields.
  **Save form** writes the current values as JSON for later.
- Request preview and **Copy as cURL**.
- Follows the editor theme (light, dark, high contrast).

## Usage

1. Run **Visual API Client: Open** from the Command Palette
   (`Ctrl/Cmd+Shift+P`).
2. Enter the URL of the specification (for example
   `https://api.example.com/openapi.json` or `https://host/service?wsdl`) and
   press **Load** — or use **Open file…** / **Paste…**.
3. Pick an operation on the left, fill in the form and press **Send**
   (`Ctrl/Cmd+Enter`).

A specification file can also be opened from the Explorer or editor tab
context menu (**Open in Visual API Client**) or with **Visual API Client: Open
Specification from Active Editor**, which uses the editor's unsaved text.

If the specification itself requires authentication, fill in the Bearer token,
Basic credentials or API key header first: they are sent when the
specification is downloaded too.

### Empty fields

Fields left empty are not sent, and booleans and enums start as *not set* for
the same reason. Required fields that are still empty are marked in red when
you press **Send**. The request is sent anyway, so you can see how the server
handles an incomplete request.

### Importing data

**Import JSON / XML** accepts:

- the request body as JSON or XML (for SOAP, the operation element or the
  whole `soap:Envelope`);
- for operations without a body, a JSON object whose keys are parameter names;
- a form saved with **Save form**:
  `{ "path": {…}, "query": {…}, "header": {…}, "body": … }`.

### SAML

Paste the `<saml:Assertion>` (or load it from a file) and choose where it goes:

| Placement | What is sent |
| --- | --- |
| WS-Security SOAP header | `<wsse:Security><saml:Assertion …/></wsse:Security>` in the SOAP header |
| Authorization header | `Authorization: SAML <base64 of the assertion>` — scheme and encoding (Base64, Base64URL, none) are configurable |
| Custom header | `<Header-Name>: <encoded assertion>` |

The extension uses the supplied assertion and applies the selected encoding
where applicable. It does not sign the assertion or obtain one from an identity
provider.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `visualApiClient.timeoutSeconds` | `30` | How long to wait for a response |
| `visualApiClient.followRedirects` | `true` | Follow up to 5 redirects |
| `visualApiClient.allowInsecureTls` | `false` | Disable TLS certificate verification (trusted test servers only) |
| `visualApiClient.recentSpecifications` | `10` | How many specification locations to remember (0 = none) |

Requests go through VS Code's proxy settings (`http.proxy`).

## Privacy

No telemetry. The extension sends requests only to the specifications,
referenced documents and API endpoints you work with. Credentials stay in
memory while the panel is open; only recent specification locations are
remembered. See [SECURITY.md](SECURITY.md) for details and safe-usage notes.

## Current limitations

- No OAuth 2.0 / OpenID Connect flows: obtain the token elsewhere and paste it
  as a Bearer token.
- No signing of SOAP messages or SAML assertions (XML Signature) and no
  WS-Addressing headers.
- No WSDL 2.0, no HTTP bindings of WSDL, no GraphQL or gRPC.
- No collections, environments or scripting — it is a form for one call at a
  time.

## Installation

Install **Visual API Client** from the Visual Studio Code Marketplace, or
download a `.vsix` from the repository's
[Releases](https://github.com/Beata-Humeniuk/visual-api-client/releases) page
and install it with **Extensions: Install from VSIX…**.

The interface is in English.

## Feedback and security

- Bugs and feature requests:
  [GitHub Issues](https://github.com/Beata-Humeniuk/visual-api-client/issues)
- Security issues: see [SECURITY.md](SECURITY.md). Please never include real
  tokens, passwords or SAML assertions in reports.

## License

[MIT](LICENSE). See also the [changelog](CHANGELOG.md).
