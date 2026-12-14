{
	email {$ACME_EMAIL:admin@usestakesync.xyz}
	grace_period 10s
	servers {
		protocols h1 h2 h3
	}
}

(base) {
	encode zstd gzip
	header {
		Strict-Transport-Security "max-age=31536000; includeSubDomains"
		X-Content-Type-Options "nosniff"
		Referrer-Policy "strict-origin-when-cross-origin"
		-Server
		-X-Powered-By
	}
	log {
		output stdout
		format console
	}
}

(noframe) {
	header {
		X-Frame-Options "DENY"
		Content-Security-Policy "frame-ancestors 'none'"
	}
}

(admin) {
	header {
		X-Robots-Tag "noindex, nofollow"
		Referrer-Policy "no-referrer"
	}
}

# ---------- Klyro (filled in by canary.py) ----------
# klyro-routes

# ---------- StakeSync ----------
usestakesync.xyz {
	import base
	import noframe
	header Permissions-Policy "camera=(self), geolocation=(self), microphone=(), payment=(), usb=()"

	# Link-preview bots get server-rendered meta tags (was a Vercel function).
	@bots {
		header_regexp User-Agent "(?i)(whatsapp|facebookexternalhit|facebot|meta-externalagent|twitterbot|slackbot|slack-imgproxy|discordbot|linkedinbot|telegrambot|skypeuripreview|teams|pinterest|redditbot|applebot|embedly|iframely|vkshare|quora link preview|snapchat|viber|signal|mastodon|cardyb|bluesky|googlebot|bingbot|duckduckbot|yandex|google-inspectiontool|outbrain|tumblr|nuzzel|w3c_validator)"
		path_regexp og ^/(i|join|c|orgs)/([^/]+)$
	}
	handle @bots {
		rewrite * /api/og?path=/{re.og.1}/{re.og.2}&{query}
		reverse_proxy stakesync-og:3001
	}
	handle {
		reverse_proxy stakesync-web:8080
	}
}

www.usestakesync.xyz {
	redir https://usestakesync.xyz{uri} permanent
}

api.usestakesync.xyz {
	import base
	import noframe
	request_body {
		max_size 25MB
	}
	reverse_proxy stakesync-api:3000
}

admin.usestakesync.xyz {
	import base
	import noframe
	import admin
	header Permissions-Policy "camera=(), geolocation=(), microphone=(), payment=(), usb=()"
	reverse_proxy stakesync-admin:8080
}
