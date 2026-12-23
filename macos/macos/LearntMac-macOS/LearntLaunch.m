#import <React/RCTBridgeModule.h>
#import <React/RCTViewManager.h>
#import <React/RCTEventEmitter.h>

@interface RCT_EXTERN_MODULE(LearntLaunch, RCTEventEmitter)
RCT_EXTERN_METHOD(saveLessonPack:(NSString *)windowId filename:(NSString *)filename json:(NSString *)json resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(takeToken:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(readAppearance:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(isWindowFocused:(NSString *)windowId resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(readPracticeCacheLimit:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(writePracticeCacheLimit:(NSNumber *)limit resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(readPractice:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(writePractice:(NSString *)json expected:(NSString *)previous resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(readRecentLessons:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(writeRecentLessons:(NSString *)json expected:(NSString *)previous resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(readHomeQuestions:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(writeHomeQuestions:(NSString *)json expected:(NSString *)previous resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(writeAppearance:(NSString *)json)
RCT_EXTERN_METHOD(setShortcuts:(NSString *)windowId values:(NSDictionary *)values)
RCT_EXTERN_METHOD(captureShortcut:(NSString *)windowId active:(BOOL)active)
RCT_EXTERN_METHOD(setBrowserSession:(NSString *)token hostUrl:(NSString *)hostUrl resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(exportLibrary:(NSString *)hostUrl windowId:(NSString *)windowId resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(choosePersonalBackup:(BOOL)save resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(chooseLessonPack:(NSString *)windowId maxBytes:(NSNumber *)maxBytes resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(startRestoredLibrary:(NSString *)dataDir windowId:(NSString *)windowId resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(closeRestoredLibrary:(NSString *)windowId resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(savePromptCollection:(NSString *)windowId filename:(NSString *)filename json:(NSString *)json resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
RCT_EXTERN_METHOD(choosePromptCollection:(NSString *)windowId maxBytes:(NSInteger)maxBytes resolver:(RCTPromiseResolveBlock)resolve rejecter:(RCTPromiseRejectBlock)reject)
@end

@interface RCT_EXTERN_MODULE(LearntClassroomManager, RCTViewManager)
RCT_EXPORT_VIEW_PROPERTY(request, NSDictionary)
RCT_EXPORT_VIEW_PROPERTY(deviceAppearance, NSDictionary)
RCT_EXPORT_VIEW_PROPERTY(shortcut, NSDictionary)
@end
