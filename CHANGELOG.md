# Changelog

## 0.23.6
- Clearer public description and README: requirements, installation, settings and FAQ. No change to how the shop works.

## 0.23.5
- Fixed an install check error. After a permalink change, shop links update within 10 minutes.

## 0.23.4
- Saved shop data (page addresses, category lists, payment choices, settings) now refreshes as soon as you change pages, categories, products, settings or payment plugins.

## 0.23.3
- Faster checkout and catalog pages: payment choices, the terms page and category lists are kept for a few minutes instead of read on every visit.
- If a payment method is turned off while a customer is checking out, the checkout shows the current choices instead of failing.

## 0.23.2
- Directory listing: new icon and screenshots of the shop, a product page and My account.

## 0.23.1
- Directory listing: README, licence file and checkout screenshot.

## 0.23.0
- Country and state lists are searchable: type a few letters to find one. Works with the keyboard and screen readers; without JavaScript they stay plain lists.

## 0.22.0
- Design refresh of cart, checkout and My account: tidier fields, payment and shipping choices as boxes, side-by-side layout on wide screens, clearer empty states.
- The checkout password fields show only when "Create an account" is ticked.

## 0.21.3
- Settings that did not save (buying mode and some internal settings) now save reliably.

## 0.21.2
- Fixed: the Buying mode setting said saved but did not change.

## 0.21.1
- The shop's default look follows the active theme's colours; no brand colour built in.

## 0.21.0
- Duplicate order: make a new order from an existing one in one click. Nothing is charged and no email is sent; pending orders show a payment link to send the customer.

## 0.20.0
- Order emails are editable: subject, heading, text, recipients, on or off, with a test send.
- New store emails: Cancelled order and Failed order.

## 0.19.0
- Shop › Customers: everyone who ordered, with order counts and total spent, search, sorting and CSV export.

## 0.18.0
- Shop › Reports: sales by day or month, by product, coupon and payment method, with CSV export.

## 0.17.3
- Fixed: shipping methods moved from WooCommerce were read with default prices. Checkout now uses the saved shipping settings.

## 0.17.1
- The site's AI agents can read and, with your approval, change shipping zones and methods.

## 0.17.0
- Shipping zones in Shop › Settings › Shipping: flat rate and free shipping (optionally above an order amount), with a choice for the customer.

## 0.16.3
- Product pages no longer repeat the short description when it matches the start of the description.

## 0.16.2
- Fixed setting product and option photos.

## 0.16.1
- The site's AI agents can create draft products and read product options. Publishing and deleting products wait for your approval.

## 0.16.0
- Products with options (size, colour...), each with its own price, stock and photo, in the shop, cart, checkout, orders and emails.

## 0.15.1
- Faster landing pages with a checkout form for signed-out visitors.
- An expired checkout form is sent again automatically instead of showing an error.

## 0.15.0
- Themes can restyle checkout, cart, My account and order pages by overriding their templates.

## 0.14.0
- Product reviews from verified buyers: star ratings, held for your approval, averages on product pages and cards.

## 0.13.0
- Cart mode: Add to cart, a cart page and an item count in the menu, as an alternative to Buy now.
- One-page checkout on /checkout/.

## 0.12.0
- Shop page, category and tag pages, product search, sorting, product gallery and related products.

## 0.11.4
- Coupon product rules in one clear table: any, only these, or never.

## 0.11.3
- Checkout line prices update as the quantity changes.

## 0.11.0
- Product editing, Shop › Coupons, refunds on the order screen with optional restocking, and scheduled sale prices.

## 0.10.0
- Coupons from add-ons and the checkout hooks that RP Shop Cart Recovery uses.

## 0.9.0 to 0.9.4
- Customer accounts: sign in, sign up (on My account or at checkout), orders, addresses, account details and optional email confirmation.
- State and province lists per country.
- Branded sign-in screens with the store logo.

## 0.8.0
- Hold on card: authorize at checkout, capture later from the order screen.

## 0.7.0
- Shop › Settings with General, Payments, Emails and Pages tabs.

## 0.6.0
- More reliable payment handling: duplicate and late payment notices are handled once, failed updates retried in the background.

## 0.5.0 to 0.5.2
- Own Orders screens: list, status filters, search, bulk status changes, order details and private notes.
- Order completed email. Payment messages kept on the order.

## 0.4.0
- Thank-you page after payment.

## 0.3.0 and 0.3.1
- Two-step checkout (Shipping, then Payment) with quantity buttons and a coupon field. Larger fields on phones.

## 0.2.0 and 0.2.1
- Product pages, checkout, coupons, shipping, tax, orders in WooCommerce's format, order emails.

## 0.1.0
- First version.
