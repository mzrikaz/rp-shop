# RP Shop

An online store for RustPress. It replaces WooCommerce and works with the WooCommerce data you already have: products, orders, customers, coupons, shipping zones and settings stay where they are, so a WordPress shop moves over without an import.

Runs sandboxed (no server access beyond the permissions listed under Permissions) and works on shared hosting.

![Checkout: customer details, shipping address, order summary and payment](screenshot.webp)

## What it does

**For shoppers**
- Shop page, product categories and tags, product search.
- Product pages with a photo gallery, sale prices, options (size, colour...) with their own price, stock and photo, and star reviews from verified buyers.
- Cart mode (Add to cart, cart page, item count in the menu) or Buy now mode (buttons go straight to checkout).
- Checkout on one page or in two steps, with live totals, coupons, shipping choices and quantity buttons. Country and state lists are searchable (type a few letters). Works without JavaScript.
- Optional account creation at checkout (the password field shows only when the box is ticked).
- My account: orders, order details, pay for unpaid orders, saved addresses, account details, email confirmation.
- Phone-first layout, keyboard and screen reader friendly, right-to-left languages supported.

**For shop owners** (menu: Shop)
- Orders: list, filters, status changes, notes, refunds, duplicate order, capture of held card payments.
- Customers: list with spend and order counts, CSV export.
- Reports: sales by day, week or month, by product, coupon and payment method, CSV export.
- Coupons: percent or fixed amount, free shipping, expiry, minimum and maximum spend, product rules, usage limits, allowed emails.
- Settings: store address, countries you sell and ship to, currency and price format, buying mode, payments, shipping zones (flat rate, free shipping with conditions), customer accounts (sign-up rules), emails, shop pages.
- Six order emails (New order, Cancelled order, Failed order, Order received, Order completed, Order refunded), each editable with a test send.
- AI tools: the site's AI agents can create draft products (drafts only, never published) and read the store status, product options and shipping zones. Changing a product's status (publish, draft, private), deleting a product (permanent, no trash) and any shipping change wait for your approval.

## Screenshots

![Shop page with categories, product search and sale prices](screenshots/1.webp)

![Product page with gallery, quantity and Add to cart](screenshots/2.webp)

![My account: sign in or create an account](screenshots/3.webp)

## Setup

1. Install and activate RP Shop. On a site moved from WordPress, your WooCommerce products, orders and settings show up straight away.
2. Go to **Shop › Settings › General**: check the store address, currency and the countries you sell and ship to. Choose the buying mode (Cart or Buy now).
3. **Shop › Settings › Payments**: turn on a payment method. Payment methods are separate add-on plugins (for example RP Shop PayHere).
4. **Shop › Settings › Shipping**: add shipping zones and methods. With no method turned on, orders ship free.
5. **Shop › Settings › Pages**: choose your terms and conditions page. The shop and cart use the pages WooCommerce set up; checkout is at /checkout/ and the customer account at /my-account/.
6. Place a test order.

## Themes

RP Shop's pages follow the active theme's colours and fonts. Themes can:
- set the `--rps-*` CSS properties or style the `rps-*` classes;
- override any template by copying it to `templates/plugins/rp-shop/<file>` in the theme;
- read `shop_page` (cart, checkout or account) and `shop_cart_url` on shop pages, for example for a simpler checkout header;
- add `data-rps-search` to any select to make it searchable.

## Add-ons

Add-ons use RP Shop's public hooks (payment gateways, order paid, coupons, checkout capture): for example RP Shop PayHere (payments) and RP Shop Cart Recovery (reminder emails). See AGENTS.md for the hook list.

## What it stores

- WooCommerce's own tables and records: products, orders (post type shop_order), refunds, coupons, order items, shipping zones, tax rates, order stats, and the woocommerce_* options.
- Its own tables: carts (visitor carts, cleaned up over time), order_notes, reviews, captures, refund_locks, payment_retries. They can be removed in Tools › Database after uninstalling.
- Options named woocommerce_rpshop_*.
- Orders keep the buyer's IP address and browser user agent, as WooCommerce does. They also keep a review-link token, the checkout session id and the ordered cart lines (RP Shop order meta, not shown publicly).
- Customer accounts use the customer role and keep their saved addresses in user meta; email confirmation keeps a hashed token and the confirmed address in user meta.
- Cookies: in cart mode, one holds the visitor's cart token (HttpOnly) and one only the item count for the menu badge. After a review link is opened, one holds a review pass for 2 hours.

## Permissions

- Read and change content (`content:read`, `content:write`): products, orders, coupons, refunds.
- Site options (`options`): WooCommerce and RP Shop settings.
- Existing database tables it names (`tables`): woocommerce_order_items, woocommerce_order_itemmeta, woocommerce_shipping_zones, woocommerce_shipping_zone_locations, woocommerce_shipping_zone_methods, woocommerce_tax_rates, wc_order_stats.
- Send email (`mail`): order emails and account confirmation.
- Admin screens (`admin`): the Shop menu's scripts and styles.
- Users (`users`): customer accounts created at checkout or in My account.

## FAQ

**Do I need WooCommerce installed?** No. RP Shop reads the data WooCommerce left behind and takes its place.

**Can I go back to WooCommerce?** Products, orders, coupons, customers and shipping zones stay in WooCommerce's format, so WooCommerce can read them. Order notes, open carts and payment holds are kept in RP Shop's own tables and would not carry over.

**Does it work without JavaScript?** Yes. Checkout, cart and account forms all post normally; JavaScript only adds live totals, steps and search.

**Which payment methods are there?** Payment methods come as add-ons. RP Shop PayHere is available; the gateway hooks let others be built.

## Licence

MIT. See LICENSE. The icon (icon.svg) is based on Lucide's shopping-bag icon (ISC licence); its notice is in LICENSE. Country and state codes and address rules match WooCommerce's lists so that existing orders keep matching.
