pipeline {
  agent any
  triggers { pollSCM('H/5 * * * *') }
  options {
    disableConcurrentBuilds()
    timeout(time: 8, unit: 'MINUTES')
    buildDiscarder(logRotator(numToKeepStr: '8'))
  }
  stages {
    stage('Check') {
      steps {
        sh 'for f in *.js *.cjs public/*.js; do node --check "$f" || exit 1; done'
        sh 'node test.cjs'
      }
    }
    stage('Publish tested revision') {
      steps {
        sh 'git rev-parse HEAD > tested.sha'
        archiveArtifacts artifacts: 'tested.sha', fingerprint: true
      }
    }
  }
  post { always { deleteDir() } }
}
