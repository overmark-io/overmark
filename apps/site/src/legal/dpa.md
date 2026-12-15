# Overmark Cloud data processing agreement

Last updated: 15 December 2026

This agreement is part of the [Overmark Cloud terms of service](/terms). It applies whenever the content you put into Overmark Cloud includes personal data and the GDPR, the UK GDPR or the Swiss data protection act applies to you. You accept it by accepting the terms. If you need a signed copy, write to privacy@overmark.io.

**The parties.** "You" are the customer: the business whose organization holds the data. "We" are Anomys LLC-FZ, Meydan Grandstand, 6th floor, Meydan Road, Nad Al Sheba, Dubai, United Arab Emirates.

## 1. Roles

For the content of your organizations you are the controller and we are your processor. If you use Overmark for your own clients' websites and act as their processor, we are your sub-processor, and you confirm that your client allows that.

For account data, billing and our own logs we are a controller. Our [privacy policy](/privacy) covers those, and this agreement doesn't.

## 2. What we process

|                                 |                                                                                                                                                                                                                                                                                                   |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Subject, nature and purpose** | hosting Overmark Cloud for you: storing and showing comments, sending notifications, serving the widget, API, MCP and webhooks                                                                                                                                                                    |
| **Duration**                    | while you have an organization on Overmark Cloud, plus the deletion periods in section 10                                                                                                                                                                                                         |
| **People concerned**            | your team members; your reviewers, including guests who comment through the widget; anyone whose data shows on a captured page or is named in a comment                                                                                                                                           |
| **Kinds of data**               | names and email addresses; comment and reply text; the page URL and title; the pinned element (selector, XPath, a text snippet); viewport, user agent; recent console errors and warnings; screenshots of the page; IP addresses in the audit log; whatever personal data appears in any of these |
| **Special categories**          | none intended. You agree not to capture health data, payment card data or similar through Overmark                                                                                                                                                                                                |

You control what the widget captures. In each project's settings you can turn screenshots and console errors off. Password, card-number and one-time-code fields are always hidden in screenshots. Other form values are hidden unless you switch that off. You can hide any other part of a page with the `data-overmark-mask` attribute. The reviewer sees each screenshot before sending it and can remove it.

## 3. Your instructions

We process the data only to provide Overmark Cloud as the terms and the documentation describe, and as you direct through the product's settings, the API and written requests. That is your complete instruction. It includes the places and companies in section 12 and on the sub-processors page: we don't send your data anywhere else, or let it be accessed from anywhere else, without a new instruction from you or the notice in section 7. If a law that binds us requires other processing, we tell you first unless that law forbids it. If we think an instruction breaks data protection law, we tell you at once.

## 4. Your responsibilities

You are responsible for having a legal basis for the data you collect, for telling your reviewers and site visitors what the widget does, and for choosing capture settings that fit the pages it runs on.

## 5. Confidentiality

One person, the owner of Anomys, can access your data, and is bound to keep it confidential. If we ever let anyone else access it, they will first be bound to confidentiality in writing. Access goes through a single administrator account. Your admins can read the audit log. It records the first action in each 15-minute window of administrator access to your organization, not every request. Changes are logged separately.

## 6. Security

We apply the measures in Annex 1. We may change them as long as the level of protection doesn't drop. We hold no third-party security certifications.

## 7. Sub-processors

You give us general authorisation to use sub-processors. The ones we use today are on the [sub-processors page](/subprocessors).

Before adding or replacing one, we update that page and email your organization's owner at least 30 days ahead. If you object on reasonable data protection grounds within those 30 days and we can't offer a way around it, you can cancel and delete your organization before the change takes effect.

If we have to replace a sub-processor urgently, because it fails or for security reasons, we tell you as soon as we can, and you have the same 30 days to object.

We bind each sub-processor to data protection duties that match this agreement, and we remain responsible to you for what they do.

## 8. Helping you

- **Requests from individuals.** If someone asks us to see, correct or delete data that sits in your organization, we pass the request to you and don't answer it ourselves. The dashboard and API let you find, export, edit and delete that data. If you need more, we help within reason.
- **Assessments.** We give you the information you reasonably need for a data protection impact assessment or a consultation with your authority.
- **Your security and breach duties.** We help you meet your own duties to keep the data secure and to report a breach to your authority and to the people affected, with the information we have.
- **Authorities.** If an authority asks us for your data, we tell you first unless the law forbids it, and we hand over only what we're legally required to.

## 9. Breaches

If we learn of a breach of security that affects your data, we tell your organization's owner by email without undue delay, and within 72 hours of learning of it. We tell you what happened, what data and roughly how many people are affected, what we've done, and what we suggest you do. We add detail as we learn it. Telling you about a breach is not an admission that we are at fault.

## 10. Deletion and return

The organization owner can export the organization as JSON, including guests' confirmed email addresses, and delete it at any time. Screenshot files can be downloaded through the API.

After your subscription or trial ends, your organization is read-only for 90 days so you can export. We then delete it, by hand, between day 90 and day 120. Day 120 is the latest.

On request, we confirm in writing that the deletion is done.

After deletion, in either case:

- screenshot files are removed at once by the storage clean-up job, normally within minutes. We keep no earlier versions;
- the data remains in our backups until they expire, which takes about 95 days at most;
- we don't restore deleted data from backups for our own use. If we have to restore the whole database after a failure, we delete again whatever had been deleted since the backup was taken.

## 11. Audits

We give you all the information you need to show that we meet this agreement and Article 28 of the GDPR. As a start, we answer reasonable written questions once a year at no charge. If that doesn't give you what you need, or after a breach, or if your authority demands it, you or an independent auditor bound to confidentiality may audit us, including by inspection. Give us 30 days' notice (less if your authority sets a shorter time), agree the scope with us in advance, and bear your own costs. We have no office or data centre of our own, so an inspection is normally done remotely: we show you the configuration, logs and records on a call. The server is in Hetzner's data centre, where visits follow Hetzner's rules. An audit can't include access to other customers' data.

## 12. Transfers outside the EU, UK and Switzerland

Your data is stored in the European Union: the application and database in Helsinki, Finland, and screenshots and backups in Cloudflare R2 buckets created with EU jurisdiction, which keeps the stored objects in the EU. Email is sent through Amazon SES in Frankfurt, Germany. Cloudflare and Amazon belong to US groups. Their data processing terms are part of our contracts with them. Those terms include the standard contractual clauses for personal data that leaves the European Economic Area for a country without an adequacy decision. Cloudflare also states that it is certified under the EU-US Data Privacy Framework.

We are a company in the United Arab Emirates and administer the service from there. The UAE has no adequacy decision from the European Commission. So, where the GDPR applies to you, the [standard contractual clauses](https://eur-lex.europa.eu/eli/dec_impl/2021/914/oj) in Commission Implementing Decision (EU) 2021/914 form part of this agreement, with you as exporter and us as importer:

- **Module 2** (controller to processor) applies where you are a controller, **Module 3** (processor to processor) where you are a processor.
- Under Module 3 you pass our notices on to your controller, and you give us only instructions that your controller has given you.
- Clause 7 (docking): not used.
- Clause 9: option 2, general authorisation, with the 30 days' notice in section 7.
- Clause 11: the optional wording is not used.
- Clause 13: the supervisory authority is the one that supervises you. If you aren't established in the EEA, it is the authority of the member state where your GDPR representative is or, if you need none, of a member state where the people concerned are.
- Clause 17: option 1, the law of Ireland.
- Clause 18: the courts of Ireland.
- Annex I is sections 1 and 2 of this agreement, Annex II is Annex 1 below, and Annex III is the sub-processors page. For Annex I: the exporter is you, with the contact details of your organization's owner. The importer is Anomys LLC-FZ at the address above, privacy@overmark.io. The transfer is continuous. The data is kept for the periods in section 10. Sub-processors process it for the purposes and the time shown on the sub-processors page.
- Accepting the terms counts as signing the clauses and their annexes, on the day you accept.

The Commission says these clauses are meant for importers whose processing the GDPR doesn't already cover directly. If they can't apply to us as standard contractual clauses for that reason, we still keep every commitment in them towards you and the people concerned, as terms of this agreement.

**United Kingdom.** Where the UK GDPR applies, the UK International Data Transfer Addendum to the EU clauses (version B1.0) applies as well. Its tables are filled in with the information above, and either of us may end the addendum as its section 19 allows.

**Switzerland.** Where the Swiss data protection act applies, the clauses apply with references to the GDPR read as references to that act, and the Swiss Federal Data Protection and Information Commissioner as the authority. "Member state" then includes Switzerland, so people in Switzerland can claim their rights where they live.

If these clauses and the rest of this agreement disagree, the clauses win.

## 13. Liability and law

The liability limits in the terms apply to this agreement, except where the standard contractual clauses or the law say they can't. Subject to section 12, the law and courts named in the terms apply. Nothing in this agreement or the terms limits what either of us owes directly to the people whose data it is, or what an authority can impose.

## Annex 1: security measures

What we do:

**Hosting and network**

- One shared-CPU cloud server at Hetzner in Helsinki. It also runs our separate staging instance.
- A provider firewall and a host firewall that let in web traffic (ports 80 and 443), SSH and ping only. The database isn't reachable from the internet.
- SSH by key only, no passwords, with automatic blocking after repeated failed attempts.
- Automatic installation of operating system security updates.
- Each production release is pinned to an exact image digest and tested on the staging instance first.

**Encryption**

- TLS for all connections to the app, the API and the widget.
- Screenshots encrypted at rest by Cloudflare R2, with keys Cloudflare manages, in a private bucket with EU jurisdiction, reached over TLS only.
- Database backups encrypted before they leave the server. The key that reads the nightly dumps is not kept on the server.
- Passwords stored hashed. Invitation, API and widget tokens stored as hashes.

**Access**

- One administrator account can reach customer organizations. It requires two-factor sign-in. The organization's audit log records access as described in section 5.
- Storage and email credentials limited to the single task and bucket each is for.
- Inside the product: roles per organization and project, an allow-list of domains for each widget, and a re-check of permissions on each write.

**Separation**

- All customers share one application and database. Each query is scoped to the organization and project of the person asking, and automated tests cover that isolation.

**Resilience**

- Continuous database backup with point-in-time restore for up to 14 days, plus nightly dumps kept for 14 days and monthly dumps kept for 95 days, stored with a different provider from the server.
- Hetzner also keeps up to 7 daily images of the whole server disk, in the same location. These are Hetzner's own backups. We don't encrypt them separately. In normal recovery we expect to lose at most about 5 minutes of data. If the server is compromised and the continuous backups are destroyed, we rely on the locked daily dumps and may lose up to 24 hours of database changes, assuming successful daily backups.
- A restore test each quarter. The first one was done before launch, in December 2026.
- An uptime check that runs outside the server, at Cloudflare, with alerts to us by email.

**Logging**

- Application and proxy logs kept on the server for 30 days at most, not shipped to any third party. We don't log tokens or the bodies of emails.
- An audit log per organization, visible to its admins and deleted with the organization. Only a record of the deletion, with the organization ID and time, remains.

**Limits you should know about**

- The service runs on one server, so a hardware failure means downtime until we restore.
- Screenshot files are stored once, in Cloudflare R2. They aren't in the database backups and have no earlier versions, so a deleted or lost screenshot can't be brought back.
- The live database on the server's disk is not encrypted at rest. It relies on Hetzner's protection of its data centre and of that disk. The same goes for Hetzner's daily images of the server.
- One person operates the service, from the United Arab Emirates. We have no security certifications and no independent penetration test report.
