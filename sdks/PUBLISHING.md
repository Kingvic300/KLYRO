# Publishing the SDKs

Only a person with the accounts can do this. Each version can be published once and not changed, so check the name and version first. None of these commands needs a secret typed into a file in this repository.

Before you start: `python3 sdks/generate.py --check` must say `out of date: nothing`.

GitHub builds and tests all of them on each change (the `sdks` workflow), and keeps the finished packages on the run for 14 days under Artifacts. Publish only from a commit whose run is green. Get the packages with `gh run download <run id>`.

## npm (TypeScript)

Create the organisation `klyro` at https://www.npmjs.com/org/create first. If the name is taken, change `name` in `sdk/package.json`; the frontend and backend import `@klyro/sdk`, so rename there too.

```sh
npm login
npm run build -w sdk && npm test -w sdk   # always: publishing does not build by itself
npm publish -w sdk --dry-run      # read the file list
npm publish -w sdk --access public
```

## PyPI (Python): `klyro-sdk`

`klyro` belongs to someone else there. People still write `import klyro`.

```sh
cd sdks/python
python3 -m venv .venv && .venv/bin/pip install build twine
.venv/bin/python -m build
.venv/bin/twine check dist/*
.venv/bin/twine upload dist/*     # user: __token__, password: your API token
```

## Maven Central (Java): `io.github.kingvic300:klyro`

1. Sign in at https://central.sonatype.com with the GitHub account **Kingvic300**. That gives you the namespace `io.github.kingvic300`.
2. Make a user token there and put it in `~/.m2/settings.xml` as the server `central`.
3. Have a GPG key, and send its public half to a key server: `gpg --keyserver keyserver.ubuntu.com --send-keys <id>`.
4. Install a JDK (11 or later) and Maven.

```sh
cd sdks/java
mvn deploy -P release
```

Then open Deployments on central.sonatype.com and press Publish.

## Go

There is no registry: a tag publishes it. The tag must start with the folder.

```sh
git tag sdks/go/v0.1.0 && git push origin sdks/go/v0.1.0
```

## NuGet (.NET): `Klyro`

```sh
cd sdks/dotnet
dotnet pack -c Release -o dist
dotnet nuget push dist/Klyro.0.1.0.nupkg -s https://api.nuget.org/v3/index.json -k <your API key>
```

## RubyGems (Ruby): `klyro`

```sh
cd sdks/ruby
gem build klyro.gemspec
gem push klyro-0.1.0.gem
```

## Packagist (PHP): `klyro/klyro`

Packagist reads `composer.json` from the top of a repository, so PHP needs a repository of its own.

```sh
git subtree split --prefix=sdks/php -b php-sdk
git push https://github.com/Kingvic300/klyro-php.git php-sdk:main   # after creating that empty repository
```

Tag it `v0.1.0` there, then submit its address at https://packagist.org/packages/submit.

## After

The SDK page of the docs says that nothing is on a registry yet (`SDKS` in `frontend/src/lib/docs.ts`). Change it to the install commands of what you published.
