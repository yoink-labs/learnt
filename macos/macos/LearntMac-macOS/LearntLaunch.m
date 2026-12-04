#import <React/RCTBridgeModule.h>
#import <React/RCTViewManager.h>

@interface RCT_EXTERN_MODULE(LearntLaunch, NSObject)
RCT_EXTERN_METHOD(takeToken:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(setBrowserSession:(NSString *)token resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
@end

@interface RCT_EXTERN_MODULE(LearntClassroomManager, RCTViewManager)
RCT_EXPORT_VIEW_PROPERTY(request, NSDictionary)
@end
