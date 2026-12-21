#!/bin/sh
# 내부망용 사설 인증기관(CA) + 서버 인증서 생성
# 사용법: sh scripts/gen-cert.sh <서버IP 또는 도메인> [추가 이름...]
#  예)    sh scripts/gen-cert.sh 10.10.1.20 messenger.corp.local
# 생성된 certs/ca.crt 를 사내 PC의 '신뢰할 수 있는 루트 인증 기관'에 배포(GPO 등)하면
# 브라우저 경고 없이 HTTPS로 접속할 수 있습니다.
set -e
[ -z "$1" ] && { echo "사용법: sh scripts/gen-cert.sh <서버IP 또는 도메인> [추가 이름...]"; exit 1; }
cd "$(dirname "$0")/.."
mkdir -p certs && cd certs

SAN=""
for n in "$@" localhost 127.0.0.1; do
  if echo "$n" | grep -Eq '^[0-9.]+$'; then SAN="$SAN,IP:$n"; else SAN="$SAN,DNS:$n"; fi
done
SAN="${SAN#,}"

if [ ! -f ca.key ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 3650 -keyout ca.key -out ca.crt -subj "/CN=Intranet Messenger Root CA"
fi
openssl req -newkey rsa:2048 -nodes -keyout server.key -out server.csr -subj "/CN=$1"
printf "subjectAltName=%s\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n" "$SAN" > server.ext
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 825 -sha256 -extfile server.ext -out server.crt
rm -f server.csr server.ext
echo ""
echo "인증서 생성 완료: certs/server.crt, certs/server.key (SAN: $SAN)"
echo "사내 PC에 배포할 루트 인증서: certs/ca.crt"
echo "config.json 에서 \"https\": { \"enabled\": true } 로 설정한 뒤 서버를 재시작하세요."
