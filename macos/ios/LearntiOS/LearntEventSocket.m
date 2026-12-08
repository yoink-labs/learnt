// Device event sockets use bearer authentication. The generic React Native
// iOS WebSocket sends an Origin and cookies, which the LAN host rejects.
#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>

@interface LearntEventSocket : RCTEventEmitter <NSURLSessionWebSocketDelegate>
@end

@implementation LearntEventSocket {
  NSURLSession *_session;
  NSMutableDictionary<NSNumber *, NSURLSessionWebSocketTask *> *_tasks;
}

RCT_EXPORT_MODULE()

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

- (NSArray<NSString *> *)supportedEvents
{
  return @[@"learntSocketOpen", @"learntSocketMessage", @"learntSocketClose"];
}

- (dispatch_queue_t)methodQueue
{
  return dispatch_get_main_queue();
}

- (void)prepareSession
{
  if (!_session) {
    NSURLSessionConfiguration *config = [NSURLSessionConfiguration ephemeralSessionConfiguration];
    config.HTTPShouldSetCookies = NO;
    config.HTTPCookieStorage = nil;
    config.URLCredentialStorage = nil;
    _session = [NSURLSession sessionWithConfiguration:config delegate:self delegateQueue:NSOperationQueue.mainQueue];
    _tasks = [NSMutableDictionary new];
  }

}

RCT_EXPORT_METHOD(connect : (nonnull NSNumber *)socketID url : (NSURL *)url authorization : (NSString *)authorization)
{
  [self prepareSession];
  NSMutableURLRequest *request = [NSMutableURLRequest requestWithURL:url];
  request.HTTPShouldHandleCookies = NO;
  [request setValue:authorization forHTTPHeaderField:@"Authorization"];
  NSURLSessionWebSocketTask *task = [_session webSocketTaskWithRequest:request];
  _tasks[socketID] = task;
  [task resume];
}

RCT_EXPORT_METHOD(connectRemote : (nonnull NSNumber *)socketID url : (NSURL *)url protocols : (NSArray<NSString *> *)protocols)
{
  [self prepareSession];
  NSURLSessionWebSocketTask *task = [_session webSocketTaskWithURL:url protocols:protocols];
  task.maximumMessageSize = 256 * 1024;
  _tasks[socketID] = task;
  [task resume];
}

RCT_EXPORT_METHOD(sendRemote : (nonnull NSNumber *)socketID base64 : (NSString *)base64)
{
  NSURLSessionWebSocketTask *task = _tasks[socketID];
  NSData *data = [[NSData alloc] initWithBase64EncodedString:base64 options:0];
  if (!task || !data) return;
  NSURLSessionWebSocketMessage *message = [[NSURLSessionWebSocketMessage alloc] initWithData:data];
  [task sendMessage:message completionHandler:^(NSError *error) {
    if (!error) return;
    dispatch_async(dispatch_get_main_queue(), ^{
      [task cancel];
      [self finishTask:task code:1006];
    });
  }];
}

RCT_EXPORT_METHOD(send : (nonnull NSNumber *)socketID text : (NSString *)text)
{
  NSURLSessionWebSocketMessage *message = [[NSURLSessionWebSocketMessage alloc] initWithString:text];
  [_tasks[socketID] sendMessage:message completionHandler:^(__unused NSError *error) {}];
}

RCT_EXPORT_METHOD(close : (nonnull NSNumber *)socketID)
{
  NSURLSessionWebSocketTask *task = _tasks[socketID];
  [_tasks removeObjectForKey:socketID];
  [task cancelWithCloseCode:NSURLSessionWebSocketCloseCodeNormalClosure reason:nil];
}

- (void)invalidate
{
  dispatch_async(dispatch_get_main_queue(), ^{
    [self->_tasks removeAllObjects];
    [self->_session invalidateAndCancel];
    self->_session = nil;
  });
  [super invalidate];
}

- (NSNumber *)socketIDForTask:(NSURLSessionTask *)task
{
  return [_tasks allKeysForObject:task].firstObject;
}

- (void)receive:(NSURLSessionWebSocketTask *)task socketID:(NSNumber *)socketID
{
  __weak LearntEventSocket *weakSelf = self;
  [task receiveMessageWithCompletionHandler:^(NSURLSessionWebSocketMessage *message, NSError *error) {
    dispatch_async(dispatch_get_main_queue(), ^{
      LearntEventSocket *self = weakSelf;
      if (!self || error || self->_tasks[socketID] != task) return;
      NSString *data = message.string ?: [message.data base64EncodedStringWithOptions:0];
      if (data) [self sendEventWithName:@"learntSocketMessage" body:@{@"id": socketID, @"data": data}];
      [self receive:task socketID:socketID];
    });
  }];
}

- (void)URLSession:(NSURLSession *)session
        webSocketTask:(NSURLSessionWebSocketTask *)task
  didOpenWithProtocol:(NSString *)protocol
{
  NSNumber *socketID = [self socketIDForTask:task];
  if (!socketID) return;
  [self sendEventWithName:@"learntSocketOpen" body:@{@"id": socketID}];
  [self receive:task socketID:socketID];
}

- (void)finishTask:(NSURLSessionTask *)task code:(NSInteger)code
{
  NSNumber *socketID = [self socketIDForTask:task];
  if (!socketID) return;
  [_tasks removeObjectForKey:socketID];
  [self sendEventWithName:@"learntSocketClose" body:@{@"id": socketID, @"code": @(code)}];
}

- (void)URLSession:(NSURLSession *)session
             webSocketTask:(NSURLSessionWebSocketTask *)task
          didCloseWithCode:(NSURLSessionWebSocketCloseCode)code
                    reason:(NSData *)reason
{
  [self finishTask:task code:code];
}

- (void)URLSession:(NSURLSession *)session task:(NSURLSessionTask *)task didCompleteWithError:(NSError *)error
{
  NSInteger code = ((NSURLSessionWebSocketTask *)task).closeCode;
  if (code == NSURLSessionWebSocketCloseCodeInvalid) {
    NSHTTPURLResponse *response = [task.response isKindOfClass:[NSHTTPURLResponse class]] ? (NSHTTPURLResponse *)task.response : nil;
    code = response.statusCode == 401 ? 4401 : 1006;
  }
  [self finishTask:task code:code];
}

- (void)URLSession:(NSURLSession *)session
                       task:(NSURLSessionTask *)task
  willPerformHTTPRedirection:(NSHTTPURLResponse *)response
                 newRequest:(NSURLRequest *)request
          completionHandler:(void (^)(NSURLRequest *))completionHandler
{
  // Keep the bearer scoped to the address the learner paired with.
  completionHandler(nil);
}

@end

@interface RCT_EXTERN_MODULE(LearntRemoteCrypto, NSObject)
RCT_EXTERN_METHOD(nonce:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(key:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(seal:(NSString *)key context:(NSString *)context text:(NSString *)text resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(open:(NSString *)key context:(NSString *)context encrypted:(NSString *)encrypted resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(post:(NSString *)url body:(NSString *)body resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(sign:(NSString *)key message:(NSString *)message resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
@end
