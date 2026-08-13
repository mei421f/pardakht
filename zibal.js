const REQUEST_URL = "https://gateway.zibal.ir/v1/request";
const VERIFY_URL = "https://gateway.zibal.ir/v1/verify";
const START_URL = "https://gateway.zibal.ir/start/";

async function requestPayment({ merchant, amount, callbackUrl, description, orderId, mobile }) {
  const body = { merchant, amount, callbackUrl };
  if (description) body.description = description;
  if (orderId) body.orderId = orderId;
  if (mobile) body.mobile = mobile;

  const res = await fetch(REQUEST_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  return data; // { trackId, result, message }
}

async function verifyPayment({ merchant, trackId }) {
  const res = await fetch(VERIFY_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ merchant, trackId }),
  });
  const data = await res.json();
  return data; // { result, status, paidAt, amount, refNumber, description, orderId, message }
}

function startUrl(trackId) {
  return START_URL + trackId;
}

module.exports = { requestPayment, verifyPayment, startUrl };
