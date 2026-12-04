// Small persistent storage for the iOS client, exposed to JS as NativeModules.LearntSecureStore
// (a legacy module, reached through the new architecture's interop layer like LearntLaunch on macOS).
//
//   getSecret(key) / setSecret(key, value) / removeSecret(key)  Keychain (generic password,
//     service "dev.learnt.ios", readable after first unlock, never synced or migrated off device)
//   getItem(key) / setItem(key, value) / removeItem(key)        NSUserDefaults (drafts, client id)
//   deviceName()                                               UIDevice name, e.g. to label a pairing
//
// Every method returns a promise; the getters resolve null for a missing key.

#import <React/RCTBridgeModule.h>
#import <Security/Security.h>
#import <UIKit/UIKit.h>

static NSString *const kService = @"dev.learnt.ios";
static NSString *const kDefaultsPrefix = @"learnt.";

@interface LearntSecureStore : NSObject <RCTBridgeModule>
@end

@implementation LearntSecureStore

RCT_EXPORT_MODULE()

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

- (dispatch_queue_t)methodQueue
{
  static dispatch_queue_t queue;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    queue = dispatch_queue_create("dev.learnt.ios.LearntSecureStore", DISPATCH_QUEUE_SERIAL);
  });
  return queue;
}

static NSMutableDictionary *KeychainQuery(NSString *key)
{
  return [@{
    (__bridge id)kSecClass : (__bridge id)kSecClassGenericPassword,
    (__bridge id)kSecAttrService : kService,
    (__bridge id)kSecAttrAccount : key,
  } mutableCopy];
}

static NSString *KeychainErrorMessage(OSStatus status)
{
  NSString *message = CFBridgingRelease(SecCopyErrorMessageString(status, NULL));
  return [NSString stringWithFormat:@"Keychain error %d: %@", (int)status, message ?: @"unknown"];
}

#pragma mark - Keychain

RCT_EXPORT_METHOD(getSecret : (NSString *)key resolver : (RCTPromiseResolveBlock)resolve rejecter : (RCTPromiseRejectBlock)reject)
{
  NSMutableDictionary *query = KeychainQuery(key);
  query[(__bridge id)kSecReturnData] = @YES;
  query[(__bridge id)kSecMatchLimit] = (__bridge id)kSecMatchLimitOne;
  CFTypeRef result = NULL;
  OSStatus status = SecItemCopyMatching((__bridge CFDictionaryRef)query, &result);
  if (status == errSecItemNotFound) {
    resolve([NSNull null]);
    return;
  }
  if (status != errSecSuccess) {
    reject(@"E_KEYCHAIN", KeychainErrorMessage(status), nil);
    return;
  }
  NSData *data = CFBridgingRelease(result);
  NSString *value = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
  resolve(value ?: [NSNull null]);
}

RCT_EXPORT_METHOD(setSecret : (NSString *)key value : (NSString *)value resolver : (RCTPromiseResolveBlock)resolve rejecter : (RCTPromiseRejectBlock)reject)
{
  NSData *data = [value dataUsingEncoding:NSUTF8StringEncoding];
  NSDictionary *attributes = @{
    (__bridge id)kSecValueData : data,
    (__bridge id)kSecAttrAccessible : (__bridge id)kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
  };
  OSStatus status = SecItemUpdate((__bridge CFDictionaryRef)KeychainQuery(key), (__bridge CFDictionaryRef)attributes);
  if (status == errSecItemNotFound) {
    NSMutableDictionary *item = KeychainQuery(key);
    [item addEntriesFromDictionary:attributes];
    status = SecItemAdd((__bridge CFDictionaryRef)item, NULL);
  }
  if (status != errSecSuccess) {
    reject(@"E_KEYCHAIN", KeychainErrorMessage(status), nil);
    return;
  }
  resolve([NSNull null]);
}

RCT_EXPORT_METHOD(removeSecret : (NSString *)key resolver : (RCTPromiseResolveBlock)resolve rejecter : (RCTPromiseRejectBlock)reject)
{
  OSStatus status = SecItemDelete((__bridge CFDictionaryRef)KeychainQuery(key));
  if (status != errSecSuccess && status != errSecItemNotFound) {
    reject(@"E_KEYCHAIN", KeychainErrorMessage(status), nil);
    return;
  }
  resolve([NSNull null]);
}

#pragma mark - User defaults

RCT_EXPORT_METHOD(getItem : (NSString *)key resolver : (RCTPromiseResolveBlock)resolve rejecter : (RCTPromiseRejectBlock)reject)
{
  NSString *value = [[NSUserDefaults standardUserDefaults] stringForKey:[kDefaultsPrefix stringByAppendingString:key]];
  resolve(value ?: [NSNull null]);
}

RCT_EXPORT_METHOD(setItem : (NSString *)key value : (NSString *)value resolver : (RCTPromiseResolveBlock)resolve rejecter : (RCTPromiseRejectBlock)reject)
{
  [[NSUserDefaults standardUserDefaults] setObject:value forKey:[kDefaultsPrefix stringByAppendingString:key]];
  resolve([NSNull null]);
}

RCT_EXPORT_METHOD(removeItem : (NSString *)key resolver : (RCTPromiseResolveBlock)resolve rejecter : (RCTPromiseRejectBlock)reject)
{
  [[NSUserDefaults standardUserDefaults] removeObjectForKey:[kDefaultsPrefix stringByAppendingString:key]];
  resolve([NSNull null]);
}

#pragma mark - Offline practice

static NSURL *PracticeFile(NSError **error)
{
  NSURL *support = [NSFileManager.defaultManager URLForDirectory:NSApplicationSupportDirectory
    inDomain:NSUserDomainMask appropriateForURL:nil create:YES error:error];
  return [support URLByAppendingPathComponent:@"offline-practice.json"];
}

RCT_EXPORT_METHOD(readPractice : (RCTPromiseResolveBlock)resolve rejecter : (RCTPromiseRejectBlock)reject)
{
  NSError *error = nil;
  NSURL *file = PracticeFile(&error);
  NSString *json = file ? [NSString stringWithContentsOfURL:file encoding:NSUTF8StringEncoding error:&error] : nil;
  if (json || ([error.domain isEqualToString:NSCocoaErrorDomain] && error.code == NSFileReadNoSuchFileError)) {
    resolve(json ?: (id)[NSNull null]);
    return;
  }
  reject(@"E_PRACTICE", @"Could not open the practice downloads.", error);
}

RCT_EXPORT_METHOD(writePractice : (NSString *)json resolver : (RCTPromiseResolveBlock)resolve rejecter : (RCTPromiseRejectBlock)reject)
{
  NSError *error = nil;
  NSURL *file = PracticeFile(&error);
  if (file && [[json dataUsingEncoding:NSUTF8StringEncoding] writeToURL:file
      options:(NSDataWritingAtomic | NSDataWritingFileProtectionCompleteUntilFirstUserAuthentication) error:&error]) {
    resolve([NSNull null]);
    return;
  }
  reject(@"E_PRACTICE", @"Could not save the practice downloads.", error);
}

#pragma mark - Device

RCT_EXPORT_METHOD(deviceName : (RCTPromiseResolveBlock)resolve rejecter : (RCTPromiseRejectBlock)reject)
{
  dispatch_async(dispatch_get_main_queue(), ^{
    resolve([UIDevice currentDevice].name);
  });
}

@end
