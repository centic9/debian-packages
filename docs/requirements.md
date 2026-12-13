The system should be able to do the following:

# Functional

* Build Debian packages
* Support building for a number of Debian and Ubuntu distribution versions
  * Currently at least the following: bookworm, trixie, forky, sid, noble, resolute
* It should be easy to add a new distribution version in the future when they are released
* It should be easy to trigger builds of source code which resides in either github, the Debian salsa gitlab instance or the codeberg hosting site
* There should be an archive of builds and their output
* There should be some automated grepping of the build output to detect recurring build issues to make it easy to 
  * e.g. via a "detected root-cause" item in the UI

# User interface

* Different views of the packages, versions, distributions
  * Main list of all packages with expandable section which shows which version was successfully built for which distribution version
  * Per-Package view with all attempted builds and their success/failure
  * Links to full log-output available via link, including some automated analysis of "root-cause" 
* Add/remove/edit new packages
  * Packages have a number of configurable values:
    * is it hosted on github/salsa/codeberg
    * the location on the hosting provider, e.g. "ottok/debcraft" for https://github.com/ottok/debcraft/
    * the branch/tag/commit to build
    * i.e. "github", "centic9/mtools-ppa" and ppa/4.0.48-1 would mean to build the branch at https://github.com/centic9/mtools-ppa/tree/ppa/4.0.48-1

# Package Building

* Building always is based on a git-repository, either local or hosted on one of the supported hosting systems
* Use the debcraft tool (https://github.com/ottok/debcraft/) to build for different distribution versions
* Download a given version of the tool and use it for starting the build (see the GitHub Action at 
  .github/workflows/debian-package-debcraft.yml for sample steps) 
* Allow a system-wide configuration for the version of the debcraft build tool
* Allow to build locally or delegate building of a package to the GitHub Action 
  at https://github.com/centic9/debian-packages/blob/main/.github/workflows/debian-package-debcraft.yml
* When building on GitHub Action, periodically check if the action finished and if successful download resulting packages to local storage
* There can be multiple built versions of a package in the repository, independent of the branch/tag/commit it was built from
  * The version can be determined either from the name of resulting debian package or read from the build-output
  * Record the commit-hash which was used for building

# Export to Debian repository

* There should be an export function which uses the reprepro tool to export one Debian repository for every version that is supported
* The latest successfully built version of packages should be included

# Technology

* Easy to deploy, low memory footprint, simple architecture
* Use a simple database system, but still with enough support for datatypes and required queries
* Use a layered approach, e.g. Database <-> RESTA API server <-> UI layer
* Enable easy backup and restore of all data
* Add unit-tests for core functionaltiy

## UI

* Use Nodejs for the UI
* The UI should be a web-page which is provided by a small process on a non-public port number
* The page can then be served via a nginx instance, so sub-path hosting should be possible
