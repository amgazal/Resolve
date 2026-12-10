// Local TLS fixture. Close the first successful response after Resolve commits.
package main

import (
 "log"
 "net/http"
 "net/http/httputil"
 "net/url"
 "sync/atomic"
)
func main() {
 upstream, _ := url.Parse("http://host.docker.internal:55880")
 proxy := httputil.NewSingleHostReverseProxy(upstream)
 var dropped atomic.Bool
 proxy.ModifyResponse = func(r *http.Response) error {
  if r.StatusCode == 204 && dropped.CompareAndSwap(false,true) {
   r.Body.Close()
   panic(http.ErrAbortHandler)
  }
  return nil
 }
 log.Fatal(http.ListenAndServeTLS(":8443","/certs/receiver.pem","/certs/key.pem",proxy))
}
