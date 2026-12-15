Future requirements which are not done in the first iteration

* Comparing differences between two package versions
  * .deb files can be compared via the tool debdiff
  * source of versions can be compared using the recorded git hash, simply provide a link to the git hosting instance 
    with URL parameters to compare the two versions
* Push the resulting Debian repository to a remote server (as currently done via Ansible)
* Visualize which package is published on the remote server
* Support for other architectures
* Scheduled automated builds of newer versions/code
* LLM-based to analyze build-log for failed builds and suggest necessary fixes
* Analyze all build-failures at https://github.com/centic9/debian-packages/actions and add build-log analysis rules for them
* Make global settings configurable in the UI
* Add a 2nd type of local worker which uses sbuild instead of debcraft. Make it visible in the UI 
