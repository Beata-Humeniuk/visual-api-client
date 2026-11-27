# Visual API Client

A Visual Studio Code extension for calling REST and SOAP APIs through forms.
Load an **OpenAPI / Swagger** or **WSDL** specification and every operation
gets a form, like the one a frontend would show: labelled fields, drop-downs
for enums, sections for objects, **+** and a bin icon for lists. Press
**Send** and read the response the same way — each value next to its label
from the specification. No JSON or XML to write by hand.

![The Visual API Client panel with a generated form for an OpenAPI operation](media/screenshot.png)

## Features

- **Specifications:** OpenAPI 3.0 / 3.1 and Swagger 2.0 in JSON or YAML, and
  WSDL 1.1 with XSD (SOAP 1.1 and 1.2, document and RPC style). Load from a
  URL, a file, the active editor or pasted text. External `$ref`s, WSDL
  imports and XSD imports / includes are followed.
- **Labels from descriptions:** each field is labelled with its description
  from the spec, with the field name in small grey text underneath. Fields
  without a description are labelled with their name. Required fields have a
  red star.
- **Enums with descriptions:** a drop-down of the allowed values, with the
  description of the chosen value right next to it. Read from
  `x-enum-descriptions`, `x-enumDescriptions`, `x-ms-enum`, `oneOf` + `const`
  and `xs:enumeration` documentation.
- **Objects, lists and maps:** every object is its own collapsible section;
  lists have **+** to add an item and a bin icon to remove one; free-form maps
  have key / value rows; `oneOf` / `anyOf` get a variant selector.
  Recursive types are expanded on demand.
- **Collapse / expand all** with one switch.
- **Authorization:** Bearer token, Basic, API key (header, query or cookie),
  **SAML assertion** — in a WS-Security SOAP header, in the `Authorization`
  header (`SAML <base64>` or any scheme) or in a custom header — and
  WS-Security UsernameToken. Any number of extra headers.
- **Base URL / endpoint** defaults to the `servers` of the OpenAPI document or
  the `soap:address` of the WSDL port, and can be changed.
- **Request bodies:** JSON, XML, `application/x-www-form-urlencoded`,
  `multipart/form-data` with files, raw files, and SOAP envelopes with the
  right `SOAPAction` / `action`.
- **Readable responses:** labelled values, enum descriptions, nested sections
  and numbered list items; SOAP faults shown separately. Tabs for the raw body,
  response headers and the request that was actually sent.
- **Import JSON / XML into the form:** paste or open a request body, a whole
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

If the specification itself needs authorization, fill in the Bearer token,
Basic credentials or API key header first: they are sent when the
specification is downloaded too.

### Empty fields

Fields left empty are not sent. Booleans and enums start as *not set* for the
same reason. Required fields that are still empty are marked in red when you
press **Send**; the request is sent anyway, so you can test how the server
handles it.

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

The assertion is sent as you paste it; the extension does not sign it or
request one from an identity provider.

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `visualApiClient.timeoutSeconds` | `30` | How long to wait for a response |
| `visualApiClient.followRedirects` | `true` | Follow up to 5 redirects |
| `visualApiClient.allowInsecureTls` | `false` | Accept self-signed or mismatched certificates (test servers only) |
| `visualApiClient.recentSpecifications` | `10` | How many specification locations to remember (0 = none) |

Requests go through VS Code's proxy settings (`http.proxy`).

## Privacy

No telemetry. The extension makes network requests only to the specification
locations and APIs you point it at. Tokens, passwords and SAML assertions are
kept in memory while the panel is open and are never written anywhere; only the
list of recent specification locations is remembered. See
[SECURITY.md](SECURITY.md).

## What it does not do

- No OAuth 2.0 / OpenID Connect flows: obtain the token elsewhere and paste it
  as a Bearer token.
- No signing of SOAP messages or SAML assertions (XML Signature) and no
  WS-Addressing headers.
- No WSDL 2.0, no HTTP bindings of WSDL, no GraphQL or gRPC.
- No collections, environments or scripting — it is a form for one call at a
  time.

## Development

```sh
npm install
npm test          # unit tests (node --test)
npm run compile   # type-check and bundle to out/extension.js
npm run package   # build a .vsix
```

Press `F5` in VS Code to start an Extension Development Host.

## License

[MIT](LICENSE) — see also the [changelog](CHANGELOG.md).
