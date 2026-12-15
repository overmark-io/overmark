# Overmark privacy policy

Last updated: 15 December 2026

This policy covers the website overmark.io and the hosted service Overmark Cloud at app.overmark.io. It doesn't cover Overmark instances that other people host themselves. Ask whoever runs that instance.

## Who is responsible

**Anomys LLC-FZ**, Meydan Grandstand, 6th floor, Meydan Road, Nad Al Sheba, Dubai, United Arab Emirates.

Write to privacy@overmark.io about anything in this policy. We have no data protection officer, because the law doesn't require one for us.

Where this policy says GDPR, it also means the UK GDPR and the Swiss data protection act, for people those laws protect.

We have not appointed a representative in the EU or in the UK. Write to us directly at the address above.

## Two roles

**Your account is our responsibility.** For your account, your billing status and your visits to the site, we decide what is collected and why. We are the controller.

**Your organization's content is our customer's responsibility.** Comments, screenshots, console logs and the names and email addresses of reviewers belong to the customer whose organization they're in. We process them on that customer's instructions, as a processor, under our [data processing agreement](/dpa). If you left a comment through the widget on someone's website and want it changed or deleted, ask the company that runs that website. If you write to us instead, we pass your request to them.

## What we collect and why

### On overmark.io

- **Server requests.** Cloudflare serves the site and briefly processes your IP address and browser details to deliver pages and block attacks.
- **Page statistics.** We use Cloudflare Web Analytics to count page views, referring sites, countries and browser types. According to Cloudflare, it uses no cookies, stores nothing in your browser and doesn't fingerprint you. We see totals, not people.

The site sets no cookies and has no advertising or cross-site tracking. It serves fonts from overmark.io itself.

Legal basis: our legitimate interest in running the site and knowing whether anyone reads it.

### When you visit a website that uses the Overmark widget

Your browser loads the widget from app.overmark.io, so our server sees your IP address and browser details, as any web server does. They stay in our server logs for 30 days at most, to find faults and attacks. Legal basis: our legitimate interest in keeping the service running and secure. Anything you then write or capture with the widget belongs to the company that runs that website (see "Two roles").

### When you have an Overmark Cloud account

| Data                                                                                                                                                                                              | Why                                                                                                                     | Legal basis         |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------- |
| Name, email address, password (stored hashed)                                                                                                                                                     | to give you an account and sign you in                                                                                  | contract            |
| Sessions: IP address, browser user agent, sign-in times                                                                                                                                           | to keep you signed in and let you see and end your sessions                                                             | contract            |
| Organizations and projects you belong to, your role, invitations sent to your email                                                                                                               | to give you the right access                                                                                            | contract            |
| Audit log: who did what, when, from which IP address                                                                                                                                              | security, and so an organization's admins can see what happened. We also keep it for the organization, as its processor | legitimate interest |
| Rate-limit and abuse records, including IP addresses and a hash of email addresses that sign-up mail was sent to                                                                                  | to stop bulk sign-ups and mail-bombing                                                                                  | legitimate interest |
| Server logs with IP addresses                                                                                                                                                                     | to find faults and attacks                                                                                              | legitimate interest |
| Plan, subscription status, Polar subscription and checkout IDs, and the payer’s Overmark user ID                                                                                                  | to know what your organization has paid for                                                                             | contract            |
| Trial record: a keyed hash (HMAC) of your normalized email, user and organization IDs and trial start time, kept for 2 years                                                                      | to prevent repeated free trials                                                                                         | legitimate interest |
| Checkout consent: user, organization and Polar checkout IDs, plan, billing interval, the exact wording you accepted, the "Last updated" date of the terms in force and the time, kept for 6 years | to show that you confirmed you were buying for a business and agreed to the terms                                       | legitimate interest |
| Emails you send us                                                                                                                                                                                | to answer you                                                                                                           | legitimate interest |

Where the table says contract, that is the contract with you. If you use Overmark for your employer or a client, the contract is with them, and we rely on our legitimate interest in providing the service to them through you. When a law that binds us requires us to keep or hand over data, that legal obligation is the basis.

You need to give us a name and an email address to have an account. Without them we can't provide one. Nothing else in the table is required by law.

Most of this comes from you. If someone invites you to an organization or a project, we get your email address from them and use it to send the invitation.

We also send you service email: verification links, password resets, invitations, comment notifications you can turn off, and the trial and billing notices described in the terms. We don't send marketing email.

### Payments

Polar Software, Inc. sells Overmark Cloud subscriptions as merchant of record and uses Stripe to process cards. When you pay, you give your name, email, billing address, tax ID and card details to Polar, not to us. Polar is responsible for that data under its own privacy policy. When you start a checkout, we send Polar your email address, your IP address (Polar uses it to work out tax and to prevent fraud), your Overmark user ID so it can find your customer account, and your organization ID to link the subscription. Polar's checkout also asks you to confirm that you're buying for a business, and Polar keeps your answer with the order. We store the checkout and subscription IDs and subscription status. We never see your card number.

### Cookies and browser storage in the app

The app uses three cookies to sign you in: a session cookie to keep you signed in, a sign-up cookie to recognize the browser where you registered, and a temporary challenge cookie during two-factor sign-in. If you choose a light or dark theme, a separate preference cookie remembers it for a year or until you switch back to the system setting. The app also keeps small items in your browser's local and session storage, such as which organization you last opened. None of it is used for tracking, and there's no analytics or advertising code in the app, so there's no consent banner.

The widget on a customer's site keeps a few items in that site's browser storage to remember a reviewer's sign-in and the widget's state. It sets no cookies. The browser requests a small loader when the page opens. The widget can load in the background before you open it, for example if the site enables the feedback button (`data-button`) or restores a previous session.

## What we don't do

We don't sell personal data. We don't show ads. We don't build profiles of you, make automated decisions about you, or use your content to train AI models.

## Who receives data

We use these companies to run Overmark. The current list with details is on the [sub-processors page](/subprocessors).

- **Hetzner** hosts the application and database in Helsinki, Finland.
- **Cloudflare** stores screenshots and encrypted backups in its R2 storage, in buckets restricted to the European Union. It also runs our DNS, serves overmark.io, forwards mail sent to our @overmark.io addresses, and runs the check that tells us when the service is down.
- **Amazon Web Services** sends our email and our internal alerts from Frankfurt, Germany.
- **Polar** and **Stripe** handle payments, as described above.
- **Google** hosts the mailbox (Google Workspace) where email sent to our @overmark.io addresses arrives.

We also disclose data when a law or court order that binds us requires it. If that ever concerns a customer's content, we tell the customer first unless we're forbidden to.

Only one person, the owner of Anomys, can access customer organizations. That access goes through one administrator account protected by two-factor sign-in. The organization's admins can see the first action in each 15-minute access window in their audit log, not a record of every request. Changes are logged separately.

## Where data is processed

Accounts, content, screenshots and backups are stored in the European Union: the database in Finland, and screenshots and backups in Cloudflare R2 storage set to keep data in the EU. Email is sent from Germany.

Anomys is based in the United Arab Emirates, and we administer the service from there. So your data is accessed from a country that the EU, the UK and Switzerland have not recognised as giving adequate protection. For your account data, the GDPR applies to us directly wherever we are, and this policy and your rights hold in full. For customer content, our customers have the European Commission's standard contractual clauses with us, through the data processing agreement.

Cloudflare, Google, Polar and Stripe are US companies or belong to US groups, and may process data in the United States. Cloudflare, Google and Stripe each state that they are certified under the EU-US Data Privacy Framework, its UK extension and the Swiss-US framework. Cloudflare's and Google's data processing terms with us also include the European Commission's standard contractual clauses, for transfers the framework doesn't cover. Polar's data processing terms rely on the standard contractual clauses. Ask us at privacy@overmark.io for a copy of the clauses.

## How long we keep it

| Data                                     | Kept for                                                                                                                                     |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Your account                             | until you ask us to delete it. We do that within 30 days. You first need to delete or hand over any organization you own                     |
| An organization's content                | until its owner deletes it. After a subscription or trial ends, we delete it between day 90 and day 120 (see the terms)                      |
| Sessions                                 | until you sign out, or 30 days after you last used them                                                                                      |
| Copies of emails we sent you             | 30 days                                                                                                                                      |
| Application and proxy logs on the server | 30 days at most                                                                                                                              |
| Deleted screenshots                      | removed at once by the storage clean-up job, normally within minutes. We keep no earlier versions                                            |
| Backups                                  | deleted data leaves all backups within about 95 days                                                                                         |
| Organization audit log                   | until the organization is deleted. We keep only a deletion record with the organization ID and time, without names, user IDs or IP addresses |
| Trial record                             | 2 years from the start of the trial, even if you delete the organization or account                                                          |
| Checkout consent                         | 6 years from consent, even if you delete the organization or account                                                                         |
| Support email                            | 2 years from the last message in the conversation                                                                                            |
| Invoices and payment records             | kept by Polar for as long as tax law requires                                                                                                |

We can't remove one person's data from a backup. If we ever restore from a backup, we delete again whatever had been deleted since the backup was taken.

## Your rights

If the GDPR or a similar law applies to you, you can ask us to show you the data we hold about you, correct it, delete it, limit how we use it, or give it to you in a portable format. Write to privacy@overmark.io. We answer within one month and don't charge.

**You can object** at any time to processing that rests on our legitimate interest, for reasons that have to do with your situation. We then stop, unless we have compelling reasons to continue or need the data for legal claims.

Organization owners can export the organization's data as JSON from the dashboard, including guests' confirmed email addresses and links to screenshots. Owners can also delete the organization themselves.

You can also complain to the data protection authority where you live or work, or where you think the law was broken. In the UK that is the Information Commissioner's Office, and in Switzerland the Federal Data Protection and Information Commissioner. We'd like the chance to fix the problem first.

## Children

Overmark is a work tool, sold to businesses only. It isn't meant for anyone under 16, and we don't knowingly collect their data.

## Security

Connections are encrypted with TLS. Screenshots and database backups are encrypted at rest. The live database on the server is not. We store passwords and invitation, API and widget tokens as hashes. We store session tokens as issued. The server accepts only web traffic and key-based administrator logins, and installs security updates automatically. The [data processing agreement](/dpa) lists the measures in full. We hold no security certifications such as SOC 2 or ISO 27001.

If a breach puts your data at risk, we tell you and the authorities as the law requires.

To report a vulnerability, use the Security tab of the [GitHub repository](https://github.com/overmark-io/overmark).

## Changes

When we change this policy we change the date at the top. If the change matters, we email account holders before it applies.
