'use strict';
// Every address a service uses, so that no part of it sees another IP than the rest. Opening only
// instagram.com through a server is not enough: the same page also talks to facebook.com, fbsbx.com,
// ipification.com and so on, and Meta would find the real country there.
// Sources: the addresses the services themselves name (content-security-policy of their pages, help pages
// for network administrators) and https://github.com/v2fly/domain-list-community (MIT).
// Left out on purpose: names shared by half the web (google.com, paypal.com, amazonaws.com).
const list = (s) => s.trim().split(/\s+/);

/** own: names belonging to the service; also: captcha, error reports and storage it uses at other companies. */
const SERVICES = {
  // One company, one account system: they go together or not at all.
  meta: {
    own: list(`
      instagram.com cdninstagram.com ig.me igcdn.com igsonar.com igtv.com instagram-brand.com instagram-engineering.com instagram-help.com instagram-press.com
      facebook.com facebook.net facebook.org fb.com fb.me fb.gg fb.watch fbwat.ch fburl.com fbcdn.com fbcdn.net fbsbx.com fbsbx.net facebookmail.com facebookbrand.com facebookconnect.com
      facebook-hardware.com fbthirdpartypixel.com fbthirdpartypixel.net fbthirdpartypixel.org accountkit.com atdmt.com atdmt2.com atlasdmt.com liverail.com crowdtangle.com tfbnw.net
      freebasics.com internet.org expresswifi.com workplace.com messenger.com m.me fbmessenger.com
      threads.net threads.com whatsapp.com whatsapp.net whatsapp.org whatsapp.cc whatsapp.info whatsapp.tv whatsappbrand.com wa.me
      meta.com atmeta.com meta.ai metaaiusercontent.com metaaivm.com muse.ai vibes.ai llama.com oculus.com oculuscdn.com oculusvr.com ocul.us`),
    also: list('fbcdn-a.akamaihd.net fbcdn-profile-a.akamaihd.net ipification.com arkoselabs.com meta-ohttp-relay-prod.fastly-edge.com meta.privacy-gateway.cloudflare.com'),
  },
  discord: {
    own: list(`discord.com discord.gg discord.co discord.dev discord.design discord.gift discord.gifts discord.media discord.new discord.store discord.tools dis.gd
      discordapp.com discordapp.net discordapp.io discordcdn.com discordsays.com discord-activities.com discordactivities.com discordpartygames.com discordvibeapps.com discordmerch.com discordstatus.com`),
    also: list('discord-attachments-uploads-prd.storage.googleapis.com hammerandchisel.ssl.zendesk.com hcaptcha.com challenges.cloudflare.com k-id.com incodesmile.com o64374.ingest.sentry.io'),
  },
  spotify: {
    own: list(`spotify.com spotify.net spotify.link spotify.design spoti.fi tospotify.com byspotify.com scdn.co pscdn.co spotifycdn.com spotifycdn.net spotifycodes.com spotifycharts.com
      spotifyforbrands.com spotify-everywhere.com`),
    also: list(`audio-ak-spotify-com.akamaized.net audio4-ak-spotify-com.akamaized.net heads-ak-spotify-com.akamaized.net heads4-ak-spotify-com.akamaized.net spotify.com.edgesuite.net
      spotify.map.fastly.net spotify.map.fastlylb.net cdn-spotify-experiments.conductrics.com`),
  },
  tiktok: {
    own: list(`tiktok.com tiktok-row.net tiktok-minis.com tiktokminis.us tik-tokapi.com tiktokapis.com tiktokcdn.com tiktokcdn-eu.com tiktokcdn-us.com tiktokcdn-in.com tiktokeu-cdn.com tiktokrow-cdn.com
      tiktokd.net tiktokd.org tiktokglobalshop.com tiktokglobalshopv.com tiktokshop.com tiktokshops.eu tiktokstaticb.com tiktokus.info tiktokv.com tiktokv.eu tiktokv.us tiktokvapp.com tiktokvapp.eu
      tiktokw.eu tiktokw.us tiktokcreativeone.com ttcdn-us.com ttlivecdn.com ttlstatic.com ttoverseaus.net ttwstatic.com musical.ly muscdn.com
      byteoversea.com byteoversea.net bytedapm.com ibytedtos.com ibyteimg.com ibytedapm.com byteintl.com byteintl.net byteintlapi.com byteintlstatic.com byteglb.com isnssdk.com sgsnssdk.com
      goofy-cdn.com pangle-ads.com`),
    also: list(`tiktokcdn.com.akamaized.net tiktokcdn.com.edgesuite.net tiktokcdn-us.com.edgesuite.net tiktokv.com.edgekey.net tiktokv.com.edgesuite.net p16-tiktokcdn-com.akamaized.net arkoselabs.com
      roovza.inapps.appsflyersdk.com roovza.launches.appsflyersdk.com roovza-launches.appsflyersdk.com roovza.skadsdk.appsflyersdk.com`),
  },
  openai: {
    own: list('chatgpt.com openai.com openai.org chat.com chatgpt.site oaistatic.com oaistatsig.com oaiusercontent.com openaimerge.com searchgpt.com sora.com'),
    also: list(`openai.com.cdn.cloudflare.net openaiapi-site.azureedge.net openaiassets.blob.core.windows.net openaicom.imgix.net openaicomproductionae4b.blob.core.windows.net
      openaicom-api-bdcpf8c6d2e9atf6.z01.azurefd.net production-openaicom-storage.azureedge.net webpubsub.azure.com livekit.cloud challenges.cloudflare.com
      workos.com workoscdn.com workos.imgix.net intercom.io intercomcdn.com statsigapi.net featuregates.org browser-intake-datadoghq.com withpersona.com stripe.com stripe.network
      o207216.ingest.sentry.io o207216.ingest.us.sentry.io o33249.ingest.sentry.io o33249.ingest.us.sentry.io`),
  },
  claude: {
    own: list('claude.ai claude.com claude.app claude.dev claude.new claude.site clau.de anthropic.com ant.dev claudeusercontent.com claudemcpclient.com claudemcpcontent.com claudepages.dev'),
    also: list(`servd-anthropic-website.b-cdn.net hcaptcha.com challenges.cloudflare.com http-intake.logs.us5.datadoghq.com browser-intake-us5-datadoghq.com o1158394.ingest.us.sentry.io stripe.com stripe.network`),
  },
  notion: {
    own: list('notion.so notion.com notion.site notion.new notion.co notion-static.com notion-status.com notionusercontent.com'),
    also: list(`prod-files-secure.s3.us-west-2.amazonaws.com prod-files-secure-euc1.s3.eu-central-1.amazonaws.com prod-files-secure-apne1.s3.ap-northeast-1.amazonaws.com prod-files-secure-apne2.s3.ap-northeast-2.amazonaws.com
      prod-notion-temporary-files-usw2.s3.us-west-2.amazonaws.com prod-notion-temporary-files-euc1.s3.eu-central-1.amazonaws.com prod-notion-temporary-files-apne1.s3.ap-northeast-1.amazonaws.com
      http-inputs-notion.splunkcloud.com d8ejoa1fys2rk.cloudfront.net hcaptcha.com`),
  },
  slack: {
    own: list('slack.com slack.dev slack-core.com slack-edge.com slack-files.com slack-imgs.com slack-msgs.com slack-redir.net slack-status.com slackb.com slackhq.com slackcertified.com slackdemo.com'),
    also: list('d1kmis9bmaw00z.cloudfront.net d3lnqemdnbueq4.cloudfront.net d34u8crftukxnk.cloudfront.net'),
  },
  figma: {
    own: list('figma.com figma.site'),
    also: list('figma-private-data.s3.us-west-2.amazonaws.com o22594.ingest.us.sentry.io'),
  },
  twitch: {
    own: list('twitch.tv ext-twitch.tv ttvnw.net jtvnw.net live-video.net twitchcdn.net twitchsvc.net twitchcon.com'),
    also: list(`d1g1f25tn8m2e6 d1m7jfoe9zdc1j d1mhjrowxxagfy d1ndex63qxojbr d1oca24q5dwo6d d1w2poirtb3as9 d1xhnb4ptk05mw d1ymi26ma8va5x d2aba1wr3818hz d2dylwb3shzel1 d2e2de1etea730 d2nvs31859zcd8
      d2um2qdswy1tb0 d2vjef5jvl6bfs d2xmjdvx03ij56 d36nr0u3xmc4mm d3aqoihi2n8ty8 d3c27h4odz752x d3stzm2eumvgb4 d3vd9lfkzbru3h d6d4ismr40iw d6tizftlrpuof ddacn6pr5v0tl dgeft87wbj63p dqrpb9wgowsf5
      ds0h3roq6wcgc dykkng5hnh52u`).map((d) => `${d}.cloudfront.net`),
  },
  telegram: {
    own: list(`telegram.org telegram.me telegram.dog telegram.space t.me tx.me tg.dev telegra.ph graph.org telesco.pe cdn-telegram.org telegram-cdn.org tdesktop.com telega.one comments.app contest.com
      fragment.com quiz.directory usercontent.dev`),
    also: [],
  },
};
const all = (id) => [...SERVICES[id].own, ...SERVICES[id].also];
/** The service this name belongs to, or undefined. */
const serviceOf = (domain) => Object.keys(SERVICES).find((id) => SERVICES[id].own.some((d) => domain === d || domain.endsWith(`.${d}`)));
const EVERY = [...new Set(Object.keys(SERVICES).flatMap(all))].sort();

/** Addresses a program talks to without ever asking for a name. Telegram's: https://core.telegram.org/resources/cidr.txt */
const IPS = {
  telegram: list(`91.108.4.0/22 91.108.8.0/22 91.108.12.0/22 91.108.16.0/22 91.108.20.0/22 91.108.56.0/22 91.105.192.0/23 149.154.160.0/20 185.76.151.0/24
    2001:67c:4e8::/48 2001:b28:f23c::/48 2001:b28:f23d::/48 2001:b28:f23f::/48 2a0a:f280::/32`),
};
const ipsOf = (id) => IPS[id] || [];

module.exports = { ipsOf, SERVICES, serviceOf, domainsOf: all, EVERY };
