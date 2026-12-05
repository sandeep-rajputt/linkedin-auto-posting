const axios = require('axios');

const LINKEDIN_VERSION = process.env.LINKEDIN_VERSION || '202611';

function getAuthUrl() {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: process.env.LINKEDIN_CLIENT_ID,
    redirect_uri: process.env.LINKEDIN_REDIRECT_URI,
    scope: 'openid profile w_member_social',
  });
  return `https://www.linkedin.com/oauth/v2/authorization?${params.toString()}`;
}

async function exchangeCodeForToken(code) {
  const params = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: process.env.LINKEDIN_REDIRECT_URI,
    client_id: process.env.LINKEDIN_CLIENT_ID,
    client_secret: process.env.LINKEDIN_CLIENT_SECRET,
  });

  const res = await axios.post(
    'https://www.linkedin.com/oauth/v2/accessToken',
    params.toString(),
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } }
  );
  return res.data;
}

async function getUserInfo(accessToken) {
  const res = await axios.get('https://api.linkedin.com/v2/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  return res.data;
}

async function uploadImageToLinkedIn({ accessToken, authorUrn, imageUrl }) {
  const initRes = await axios.post(
    'https://api.linkedin.com/rest/images?action=initializeUpload',
    { initializeUploadRequest: { owner: authorUrn } },
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'X-Restli-Protocol-Version': '2.0.0',
        'Linkedin-Version': LINKEDIN_VERSION,
      },
    }
  );

  const { uploadUrl, image: imageUrn } = initRes.data.value;
  const imgRes = await axios.get(imageUrl, { responseType: 'arraybuffer' });

  await axios.put(uploadUrl, imgRes.data, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': imgRes.headers['content-type'] || 'application/octet-stream',
    },
  });

  return imageUrn;
}

async function publishPost({
  accessToken,
  authorUrn,
  commentary,
  visibility = 'PUBLIC',
  imageUrl = null,
}) {
  const body = {
    author: authorUrn,
    commentary,
    visibility,
    distribution: {
      feedDistribution: 'MAIN_FEED',
      targetEntities: [],
      thirdPartyDistributionChannels: [],
    },
    lifecycleState: 'PUBLISHED',
  };

  if (imageUrl) {
    const imageUrn = await uploadImageToLinkedIn({
      accessToken,
      authorUrn,
      imageUrl,
    });
    body.content = { media: { id: imageUrn } };
  }

  const res = await axios.post('https://api.linkedin.com/rest/posts', body, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      'X-Restli-Protocol-Version': '2.0.0',
      'Linkedin-Version': LINKEDIN_VERSION,
    },
  });
  return res.headers['x-restli-id'] || null;
}

module.exports = {
  getAuthUrl,
  exchangeCodeForToken,
  getUserInfo,
  publishPost,
};
