# Overmark Cloud sub-processors

Last updated: 15 December 2026

These are the companies Anomys LLC-FZ uses to run Overmark Cloud. Before we add or replace a company in the first table, we update this page and email organization owners at least 30 days ahead, as the [data processing agreement](/dpa) says.

## Companies that process customer content

Customer content is what you and your reviewers put into Overmark: comments, screenshots, console logs, names and email addresses.

| Company                                   | What it does for us                                                                                                                               | Data it handles                                                                           | Where                                                    |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Hetzner Online GmbH, Germany              | hosts the shared-CPU cloud server that runs the application, database and separate staging instance, and keeps daily backup images of that server | all customer content and account data                                                     | Helsinki, Finland                                        |
| Cloudflare, Inc., USA                     | R2 file storage for screenshots and for database backups, which we encrypt before upload                                                          | screenshots; encrypted backups                                                            | European Union (R2 buckets created with EU jurisdiction) |
| Amazon Web Services EMEA SARL, Luxembourg | SES for sending email; SNS for operational alerts to us                                                                                           | the recipient address and content of each email we send. Alerts carry no customer content | Frankfurt, Germany (eu-central-1)                        |

## Companies that handle account, billing or site data only

These don't receive the content of your organizations.

| Company                                                     | What it does for us                                                                                                                                                                           | Data it handles                                                                                                                                                                  | Where                                    |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Cloudflare, Inc., USA (also in the table above for storage) | DNS for overmark.io; hosting and page statistics for the marketing site; forwarding mail sent to support@, privacy@ and admin@overmark.io; an uptime check that requests a public health page | IP addresses of visitors to overmark.io; emails people send us. The uptime check handles no personal data. Traffic to app.overmark.io does not pass through Cloudflare's network | global network, including the USA        |
| Polar Software, Inc., USA                                   | sells subscriptions as merchant of record: checkout, invoices, tax                                                                                                                            | the payer's name, email, IP address, billing address, tax ID, subscription, Overmark user ID and organization ID                                                                 | USA                                      |
| Stripe, LLC, USA                                            | processes card payments for Polar                                                                                                                                                             | card and payment details                                                                                                                                                         | USA and other countries                  |
| Google Cloud EMEA Limited, Ireland                          | Google Workspace mailbox where mail to support@, privacy@ and admin@overmark.io arrives                                                                                                       | emails people send us, and our replies                                                                                                                                           | Google's data centres, including the USA |

Polar is the seller of record for payments and decides for itself how it handles payment data, so it and Stripe act as independent controllers there, not as our processors. We list them so you can see everyone involved.

## Not on this list

- Your own integrations. Webhooks, API keys and MCP clients send data to wherever you point them.
- Analytics or advertising companies. The app uses none.
