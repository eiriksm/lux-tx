# FrankenPHP (ddev/ddev-frankenphp) runs the ZTS PHP from pkg.henderkes.com,
# installed fresh at build time. Fail the build if that is still below the
# required minimum. Bumping PHP_MIN_VERSION also invalidates the layer cache,
# forcing a rebuild.
ARG PHP_MIN_VERSION=8.4.27
RUN version="$(dpkg-query -W -f='${Version}' php-zts-cli)" \
    && dpkg --compare-versions "$version" ge "$PHP_MIN_VERSION" \
    || { echo "php-zts-cli $version is older than $PHP_MIN_VERSION" >&2; exit 1; }
