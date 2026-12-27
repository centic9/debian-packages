#!/bin/bash
#
#
# Add all debian packages to the local repository
#
# This requires to run the Ansible playbook 'debian-repository-github.yml' once

set -eu

REPO_BASEDIR=/opt/cowbuilder/aptrepo
DEB_BASEDIR=/opt/debian-packages/data/repositories/debian
DEB_ARCH=amd64

ERRORS=

for release in noble resolute bookworm trixie forky sid; do
  echo
  echo Publishing ${release}
  for i in `find ${DEB_BASEDIR}/${release} -name \*.deb`; do
    PKG=`basename ${i}`
    EXISTING=`find ${REPO_BASEDIR}/debian/${release}/pool/main -name ${PKG}`
    if [ -z ${EXISTING} ]; then
      echo Publishing deb ${i};
      # ignore errors for now to not fail when packages are built multiple times with the same version
      RET=0
      reprepro -b ${REPO_BASEDIR}/debian/${release} --component main includedeb ${release} ${i} || RET=$?
      # Try with forced "priority" as some packages do not specify "optional" any more, e.g. debcraft
      if [ $RET -eq 255 ]; then
        echo "Retrying ${i} with fixed priority: $RET"
        reprepro -b ${REPO_BASEDIR}/debian/${release} --component main --priority optional includedeb ${release} ${i} || ERRORS="${ERRORS} `basename $i`"
      fi
#    else
#      echo "Package already published"
    fi
  done

  echo
  echo Checking ${release}
  reprepro -b ${REPO_BASEDIR}/debian/${release} check

  echo
  echo Checking Pool ${release}
  reprepro -b ${REPO_BASEDIR}/debian/${release} checkpool
done

COUNTS=
for release in noble resolute bookworm trixie forky sid; do
  echo
  echo Listing ${release}
  reprepro -b ${REPO_BASEDIR}/debian/${release} list ${release}
  COUNTS="${COUNTS} ${release}: `reprepro -b ${REPO_BASEDIR}/debian/${release} list ${release} | wc -l`"
done

# print out errors, but sort the list of failed deb-files and remove duplicates
echo
echo Errors:
for error in `echo ${ERRORS} | xargs -n1 | sort -u | xargs`;do
  echo "- ${error}"
done
echo
echo Done, package counts: ${COUNTS}
