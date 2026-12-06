// Known ad channels: id → label. Claude may post any other channel name too.
export const CHANNELS = {
  google_ads: 'Google Ads',
  meta_ads: 'Meta Ads (Facebook/Instagram)',
  microsoft_ads: 'Microsoft Ads',
}
export const channelLabel = (id) => CHANNELS[id] ?? id
