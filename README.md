# express-ai-error-reporter

A plugin for Express 4 and 5. For every exception that occurs in a route, it sends an email with an error description, an AI analysis powered by OpenAI, and a screenshot of the page.

## Usage

1. Install the dependencies with `npm install`.
2. Copy `env.base` to `.env` and fill in the values.
3. Load `.env` **before** creating the plugin.

```js
require('dotenv').config();
const createErrorReporter = require('express-ai-error-reporter');
const reporter = createErrorReporter();

// ...all routes...

app.use(reporter.errorHandler); // after the routes
app.use(yourErrorHandler);      // optional, always after the reporter
```

In Express 4, wrap async route handlers with `createErrorReporter.asyncHandler(...)`. Express 5 handles this automatically. Errors caught by a route’s `try/catch` are reported only if you pass them to `next(err)`.

To shut down without losing pending emails, run `await reporter.close()`.

## Screenshots

- **Navigation** (opening a page or submitting a form) captures the error response sent to the user without running the route again.
- **fetch/XHR** reopens the page specified in the `Referer` header in a server-side Chrome instance using the user’s cookies. This reconstructs the page without any text entered in forms, JavaScript state, `localStorage`, or the `#...` fragment of the URL.
- **No page** (curl, webhooks, or a missing `Referer` or one from another domain) sends an email without a screenshot.

Only GET requests to the application itself are allowed by default. To allow requests to CDNs, add their origins to `allowedOrigins`.

## Main options

| Option | Default | Description |
|---|---|---|
| `filter(err, req)` | All errors | For example, `(err) => (err.status \|\| 500) >= 500` ignores 4xx errors. |
| `allowedOrigins` | `[]` | For example, `['https://cdn.jsdelivr.net']`. |
| `launchOptions` | `{}` | Puppeteer launch options, such as `{ executablePath }`. |
| `concurrency` / `maxQueue` | 2 / 100 | Once `maxQueue` pending reports are queued, additional errors are only logged. |

## Privacy

OpenAI receives the error name, message, code, HTTP status, stack trace, and cause, along with the request method and route pattern. It does not receive the request body, query string, cookies, or screenshot. The plugin removes known sensitive fields and patterns, but error messages may still contain other sensitive data. Screenshots may show user data, so limit who receives the emails.

## Tests

Run `npm test`. The tests do not require any packages to be installed.
