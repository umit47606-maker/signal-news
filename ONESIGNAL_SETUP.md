# OneSignal Web Push setup

1. Create a OneSignal app and configure its Web Push platform for the exact production site origin. Use OneSignal's Web SDK v16, allow the site to serve its root service worker, and configure the browser subscription/domain settings in OneSignal.
2. Add these variables to the `signal-news` service:
   - `ONESIGNAL_APP_ID`: public OneSignal App ID (the API returns this to the browser).
   - `ONESIGNAL_API_KEY`: server-only OneSignal REST API key. Never add this to frontend files.
3. Redeploy after setting both values. The admin dashboard shows whether the server has both values and provides subscriber counts, campaign sending, and delivery metric refresh.
4. For iPhone/iPad, use iOS/iPadOS 16.4 or later: open the production site in a browser, use Share → Add to Home Screen, open that icon as a web app, then tap Follow and allow notifications. A browser tab cannot request push permission.

Follow records continue using the existing JSON database and `DATA_DIR` volume. Existing followers remain followers but need to opt into browser push separately. Article push is enabled by default per publish; uncheck the option to skip a specific post. No edit endpoint currently exists, so an article cannot be sent again by editing it.

Push sends target stored OneSignal subscription IDs (deduplicated), with a 20,000-subscription per-send cap. OneSignal may report delivery counts after processing; successful means accepted by the push service, while confirmed receipt is available only when OneSignal reports it. API-supplied invalid subscription IDs are removed from the local audience.

References: [OneSignal Web SDK setup](https://documentation.onesignal.com/docs/en/web-sdk-setup), [iOS Web Push](https://documentation.onesignal.com/docs/en/web-push-for-ios), [Create notification](https://documentation.onesignal.com/reference/create-notification), [View message](https://documentation.onesignal.com/reference/view-message).
