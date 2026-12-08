# Public Instagram ID Discovery Architecture

Meta Graph API / Instagram OAuth dependencies and follower-count retrieval have been removed from the LinkedIn Lead Finder application. Instagram identification no longer requires any Meta access tokens or OAuth configuration.

## Public Discovery Sources

When discovering or enriching leads, `InstagramDiscoveryService` identifies authentic Instagram usernames/handles and canonical profile URLs (`https://www.instagram.com/<handle>/`) exclusively from legitimate public sources:

1. **Public Company Websites**: Footer/header/social anchor links (`instagram.com`, `instagr.am`, `instagram://user?username=...`).
2. **Contact & About Subpages**: Public `/contact`, `/contact-us`, `/about`, and `/about-us` pages discovered during website inspection.
3. **Structured Metadata**: JSON-LD `sameAs` arrays, `<link rel="canonical">`, and OpenGraph / `<meta>` tags (`og:url`, `og:see_also`, `al:ios:url`, `al:android:url`, `instagram:username`, `instagram:creator`, `instagram:site`).
4. **Wikidata**: Official `P2003` Instagram username statements.

## Saved Fields

For each discovered profile, the application records:
- `instagramUsername`: Clean handle (without `@`)
- `instagramProfileUrl`: Canonical `https://www.instagram.com/<handle>/` URL
- `instagramSourceUrl` / `instagramDiscoverySource`: Source page or dataset where the handle was found
- `instagramProfileStatus`: `PROFILE_FOUND`, `NOT_FOUND`, `LOOKUP_FAILED`, or `NOT_CHECKED`

Leads with only an Instagram username or profile URL are accepted, saved, and exported cleanly alongside full-contact business leads, and missing Instagram profiles never block other discovery providers.
